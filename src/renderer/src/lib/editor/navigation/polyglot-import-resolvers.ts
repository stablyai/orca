import { normalizePosixUnderRoot } from './import-candidate-paths'
import { normalizePythonImportText } from './import-path-resolver'
import { extractJavaPackageName } from './package-sibling-resolver'

export type PolyglotImportMatch = {
  candidates: string[]
  importedName: string
  isModuleTarget?: boolean
  searchAllExisting?: boolean
  pythonSubmoduleCandidates?: string[]
  isWildcard?: boolean
}

const MAX_CANDIDATES = 64
const MAX_WORKSPACE_CANDIDATES = 128
const MAX_CPP_INCLUDES = 16

const PY_ABS_FROM_IMPORT =
  /^[^\S\r\n]*from\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s+import\s+(?:\(([^)]{0,2048})\)|([^\n#]{1,512}))/gm
const PY_ABS_IMPORT = /^[^\S\r\n]*import\s+([^\n#]{1,512})/gm
const JAVA_IMPORT =
  /^[^\S\r\n]*import\s+(static\s+)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\.\*)?)\s*;/gm
const CPP_LOCAL_INCLUDE = /^[^\S\r\n]*#\s*include\s*"([^"\n]{1,512})"/gm
// Literals match before comments so comment markers inside them never hide a later `#include`; the lookbehind skips digit separators.
const CPP_NON_CODE =
  /\b(?:u8|[uUL])?R"([^\s()\\]{0,16})\([\s\S]*?(?:\)\1"|$)|"(?:\\[\s\S]|[^"\\\n])*"?|(?<!\b\d[\w.']{0,24})'(?:\\(?:\w{1,9}|[\s\S])|[^'\\\n]){1,4}'|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g
const CPP_COMMENT_OR_RAW_STRING = /^(?:\/|(?:u8|[uUL])?R")/

function blankCppCommentsAndRawStrings(sourceText: string): string {
  return sourceText.replace(CPP_NON_CODE, (match) =>
    CPP_COMMENT_OR_RAW_STRING.test(match) ? match.replace(/[^\n]+/g, ' ') : match
  )
}

const CPP_SOURCE_EXTS = new Set(['.c', '.cc', '.cpp', '.cxx'])
const CPP_HEADER_EXTS = new Set(['.h', '.hh', '.hpp', '.hxx'])
const CPP_HEADER_ORDER = ['.hpp', '.h', '.hh', '.hxx'] as const
const CPP_SOURCE_ORDER = ['.cpp', '.cc', '.cxx', '.c'] as const

function pushUniqueCandidate(
  out: string[],
  seen: Set<string>,
  rawPath: string,
  maxCandidates = MAX_CANDIDATES
): void {
  const norm = normalizePosixUnderRoot(rawPath)
  if (norm && !seen.has(norm) && out.length < maxCandidates) {
    seen.add(norm)
    out.push(norm)
  }
}

export function stripPythonTripleQuotedStrings(sourceText: string): string {
  if (!sourceText.includes('"""') && !sourceText.includes("'''")) {
    return sourceText
  }
  return sourceText.replace(/"""(?:\\[\s\S]|[^\\])*?"""|'''(?:\\[\s\S]|[^\\])*?'''/g, (m) =>
    m.replace(/[^\n]/g, ' ')
  )
}

export type PythonAbsoluteImportOptions = {
  currentRelativePath?: string
  /** When set, generate candidates only under these worktree-relative roots (up to 128 candidates). */
  onlyRoots?: readonly string[]
  /** When true, infer only nested `src/` and top-level-package-matched roots (skipping unrelated ancestor guesses). */
  matchedRootsOnly?: boolean
}

function inferPythonSourceRoots(
  currentRelativePath: string,
  topPackageName: string,
  matchedRootsOnly = false
): string[] {
  const norm = normalizePosixUnderRoot(currentRelativePath)
  if (!norm) {
    return []
  }
  const dirParts = norm.split('/').slice(0, -1)
  if (dirParts.length === 0) {
    return []
  }
  const roots: string[] = []
  const seen = new Set<string>(['', 'src'])
  const addRoot = (root: string): void => {
    if (root && !seen.has(root)) {
      seen.add(root)
      roots.push(root)
    }
  }
  // 1. Nested `src/` roots in the current file's path (e.g. `services/billing/src`), innermost first.
  let lastSrcIdx = -1
  for (let i = dirParts.length - 1; i >= 0; i -= 1) {
    if (dirParts[i] === 'src') {
      if (lastSrcIdx === -1) {
        lastSrcIdx = i
      }
      if (i > 0) {
        addRoot(dirParts.slice(0, i + 1).join('/'))
      }
    }
  }
  // 2. Non-`src` package root matching the imported top-level package (e.g. `backend/python/app/myapp/...` -> `backend/python/app`).
  if (topPackageName) {
    for (let i = dirParts.length - 1; i >= 1; i -= 1) {
      if (dirParts[i] === topPackageName) {
        addRoot(dirParts.slice(0, i).join('/'))
      }
    }
  }
  if (matchedRootsOnly) {
    return roots
  }
  // 3. Ancestor directories above any nested `src/` (plus `<ancestor>/src` when outside `src/`, e.g. `services/billing/tests/`).
  const ancestorTop = lastSrcIdx !== -1 ? lastSrcIdx : dirParts.length
  for (let i = ancestorTop; i >= 1; i -= 1) {
    addRoot(dirParts.slice(0, i).join('/'))
  }
  if (lastSrcIdx === -1) {
    for (let i = dirParts.length - 1; i >= 1; i -= 1) {
      addRoot(`${dirParts.slice(0, i).join('/')}/src`)
    }
  }
  return roots
}

/** Resolves repo-local Python absolute imports (`from app.billing import charge`, `import app.billing as b`).
 * `importText` must already exclude docstrings (see `stripPythonTripleQuotedStrings`). */
export function findPythonAbsoluteSymbolImport(
  importText: string,
  symbolName: string,
  options?: PythonAbsoluteImportOptions
): PolyglotImportMatch | null {
  if (!symbolName || !importText.includes(symbolName)) {
    return null
  }
  const maxCandidates = options?.onlyRoots ? MAX_WORKSPACE_CANDIDATES : MAX_CANDIDATES
  const addModulePaths = (out: string[], dotted: string): void => {
    const seen = new Set<string>()
    const slashPath = dotted.replace(/\./g, '/')
    const topPackage = dotted.split('.')[0]
    const roots = options?.onlyRoots ?? [
      '',
      'src',
      ...inferPythonSourceRoots(
        options?.currentRelativePath ?? '',
        topPackage,
        options?.matchedRootsOnly
      )
    ]
    for (const root of roots) {
      const prefix = root ? `${root}/${slashPath}` : slashPath
      pushUniqueCandidate(out, seen, `${prefix}/__init__.py`, maxCandidates)
      pushUniqueCandidate(out, seen, `${prefix}.py`, maxCandidates)
    }
  }

  const code = normalizePythonImportText(importText)

  for (const match of code.matchAll(PY_ABS_FROM_IMPORT)) {
    const modPath = match[1]
    const rawList = match[2] ?? match[3] ?? ''
    for (const part of rawList.split(',')) {
      const item = part.trim()
      if (!item || item === '*') {
        continue
      }
      const alias = /^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/.exec(item)
      const importedName = alias ? alias[1] : item
      const localName = alias ? alias[2] : item
      if (localName !== symbolName) {
        continue
      }
      const candidates: string[] = []
      const pythonSubmoduleCandidates: string[] = []
      addModulePaths(candidates, modPath)
      addModulePaths(pythonSubmoduleCandidates, `${modPath}.${importedName}`)
      return { candidates, importedName, pythonSubmoduleCandidates }
    }
  }

  for (const match of code.matchAll(PY_ABS_IMPORT)) {
    for (const rawItem of match[1].split(',')) {
      const item = rawItem.trim()
      const alias = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s+as\s+([A-Za-z_]\w*)$/.exec(item)
      const dotted = alias ? alias[1] : item
      if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(dotted)) {
        continue
      }
      // Unaliased `import a.b` binds `a` (the top-level package), whereas `import a.b as x` binds `x` to `a.b`.
      const localName = alias ? alias[2] : dotted.split('.')[0]
      if (localName === symbolName) {
        const candidates: string[] = []
        addModulePaths(candidates, alias ? dotted : localName)
        if (candidates.length > 0) {
          return { candidates, importedName: symbolName, isModuleTarget: true }
        }
      }
    }
  }
  return null
}

/** Where a type named by `import b.B;` can be declared in any module, or null when the cursor is on another type's member, as in `Other.B`. */
export function findJavaTypeImport({
  sourceText,
  lineText,
  lineNumber,
  column,
  symbolName
}: {
  sourceText: string
  lineText: string
  lineNumber: number
  column: number
  symbolName: string
}): {
  isNamedLike: (relativePath: string) => boolean
  isDeclaredIn: (fileText: string) => boolean
} | null {
  const cleanText = sourceText.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, ' ')
  )
  const imported = [...cleanText.matchAll(JAVA_IMPORT)].find(
    (match) => !match[1] && match[2].endsWith(`.${symbolName}`)
  )?.[2]
  if (!imported) {
    return null
  }
  const linesAbove = cleanText.split('\n').slice(0, lineNumber - 1)
  const textBeforeCursor = [...linesAbove, lineText.slice(0, column - 1)].join('\n')
  const isQualified = /\.\s*[\w$]*$/.test(textBeforeCursor)
  if (isQualified && [...lineText.matchAll(JAVA_IMPORT)][0]?.[2] !== imported) {
    return null
  }
  const parts = imported.split('.')
  const typePaths = [parts]
  // `import b.Outer.B;` is declared in `b/Outer.java`.
  for (let end = parts.length - 1; end >= 1 && /^[A-Z]/.test(parts[end - 1]); end -= 1) {
    typePaths.push(parts.slice(0, end))
  }
  const packageNames = typePaths.map((path) => path.slice(0, -1).join('.'))
  return {
    isNamedLike: (relativePath) =>
      typePaths.some((path) => `/${relativePath}`.endsWith(`/${path.join('/')}.java`)),
    // The path alone also matches `x/b/B.java`, which declares `x.b.B`.
    isDeclaredIn: (fileText) => packageNames.includes(extractJavaPackageName(fileText) ?? '')
  }
}

function inferJavaSourceRoots(currentRelativePath: string, packageName: string | null): string[] {
  const norm = currentRelativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const roots: string[] = []
  const seen = new Set<string>()
  const addRoot = (root: string): void => {
    const clean = root.replace(/^\/+|\/+$/g, '')
    if (!seen.has(clean)) {
      seen.add(clean)
      roots.push(clean)
    }
  }
  if (packageName) {
    const pkgSlash = packageName.replace(/\./g, '/')
    const dir = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : ''
    if (dir === pkgSlash) {
      addRoot('')
    } else if (dir.endsWith(`/${pkgSlash}`)) {
      const prefix = dir.slice(0, dir.length - pkgSlash.length - 1)
      addRoot(prefix)
      if (prefix.endsWith('/src/test/java') || prefix === 'src/test/java') {
        addRoot(prefix.replace(/src\/test\/java$/, 'src/main/java'))
      }
    }
  }
  addRoot('src/main/java')
  addRoot('src')
  addRoot('')
  return roots
}

/** Resolves Java explicit/static/wildcard imports (`import com.acme.Foo;`) to local `.java` candidates. */
export function findJavaLocalSymbolImport(
  sourceText: string,
  currentRelativePath: string,
  symbolName: string
): PolyglotImportMatch | null {
  if (!symbolName) {
    return null
  }
  const cleanText = sourceText.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
  const packageName = extractJavaPackageName(cleanText)
  const roots = inferJavaSourceRoots(currentRelativePath, packageName)
  const wildcardCandidates: string[] = []
  const wildcardSeen = new Set<string>()
  const enclosingTypeTiers: string[][] = []
  const pushEnclosingTypePath = (tier: number, fqnSlash: string): void => {
    let bucket = enclosingTypeTiers[tier]
    if (!bucket) {
      bucket = []
      enclosingTypeTiers[tier] = bucket
    }
    bucket.push(fqnSlash)
  }
  const addClassPath = (out: string[], seen: Set<string>, fqnSlash: string): void => {
    for (const root of roots) {
      pushUniqueCandidate(out, seen, root ? `${root}/${fqnSlash}.java` : `${fqnSlash}.java`)
    }
  }

  for (const match of cleanText.matchAll(JAVA_IMPORT)) {
    const isStatic = Boolean(match[1])
    const imported = match[2]
    if (imported.endsWith('.*')) {
      const prefixParts = imported.slice(0, -2).split('.')
      const pkgSlash = prefixParts.join('/')
      if (isStatic) {
        addClassPath(wildcardCandidates, wildcardSeen, pkgSlash)
        for (let end = prefixParts.length - 1, tier = 0; end >= 1; end -= 1, tier += 1) {
          pushEnclosingTypePath(tier, prefixParts.slice(0, end).join('/'))
        }
      } else {
        addClassPath(wildcardCandidates, wildcardSeen, `${pkgSlash}/${symbolName}`)
        for (let end = prefixParts.length, tier = 0; end >= 1; end -= 1, tier += 1) {
          pushEnclosingTypePath(tier, prefixParts.slice(0, end).join('/'))
        }
      }
      continue
    }
    const parts = imported.split('.')
    const tail = parts.at(-1)
    if (tail !== symbolName) {
      continue
    }
    const explicitCandidates: string[] = []
    const explicitSeen = new Set<string>()
    if (!isStatic || parts.length < 2) {
      addClassPath(explicitCandidates, explicitSeen, parts.join('/'))
    }
    // Member types (`import q.Outer.Inner;`) and nested static members (`import static q.Outer.Inner.member;`) live in enclosing type files.
    for (let end = parts.length - 1; end >= 1; end -= 1) {
      addClassPath(explicitCandidates, explicitSeen, parts.slice(0, end).join('/'))
    }
    return explicitCandidates.length > 0
      ? { candidates: explicitCandidates, importedName: symbolName, searchAllExisting: true }
      : null
  }

  // Enclosing type files for nested wildcard imports are added last by peel depth so primary candidates keep the shared budget.
  for (const tier of enclosingTypeTiers) {
    for (const enclosingTypePath of tier) {
      addClassPath(wildcardCandidates, wildcardSeen, enclosingTypePath)
    }
  }

  return wildcardCandidates.length > 0
    ? {
        candidates: wildcardCandidates,
        importedName: symbolName,
        searchAllExisting: true,
        isWildcard: true
      }
    : null
}

/** Collects local `#include "..."` headers and matching-stem header/source sibling paths for C/C++. */
export function findCppLocalSymbolCandidates(
  sourceText: string,
  currentRelativePath: string,
  symbolName: string
): PolyglotImportMatch | null {
  const normCur = normalizePosixUnderRoot(currentRelativePath)
  if (!normCur) {
    return null
  }
  const lastSlash = normCur.lastIndexOf('/')
  const dirRel = lastSlash === -1 ? '' : normCur.slice(0, lastSlash)
  const fileName = lastSlash === -1 ? normCur : normCur.slice(lastSlash + 1)
  const dotIdx = fileName.lastIndexOf('.')
  const stem = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName
  const ext = dotIdx > 0 ? fileName.slice(dotIdx).toLowerCase() : ''

  const candidates: string[] = []
  const seen = new Set<string>()
  const addIfNotSelf = (raw: string): void => {
    const norm = normalizePosixUnderRoot(raw)
    if (norm && norm !== normCur) {
      pushUniqueCandidate(candidates, seen, norm)
    }
  }

  // 1. Explicit local `#include "..."` headers first so they are never truncated by speculative companions.
  const cleanText = blankCppCommentsAndRawStrings(sourceText)
  let includeCount = 0
  for (const match of cleanText.matchAll(CPP_LOCAL_INCLUDE)) {
    if (includeCount >= MAX_CPP_INCLUDES) {
      break
    }
    const spec = match[1].trim()
    if (!spec || spec.startsWith('/')) {
      continue
    }
    includeCount += 1
    addIfNotSelf(dirRel ? `${dirRel}/${spec}` : spec)
    addIfNotSelf(spec)
    addIfNotSelf(`include/${spec}`)
  }

  // 2. Paired header/source sibling (`foo.cpp` <-> `foo.hpp`/`foo.h`, including `src/` <-> `include/`).
  const companionExts = CPP_SOURCE_EXTS.has(ext)
    ? CPP_HEADER_ORDER
    : CPP_HEADER_EXTS.has(ext)
      ? CPP_SOURCE_ORDER
      : null
  if (companionExts) {
    for (const cExt of companionExts) {
      addIfNotSelf(dirRel ? `${dirRel}/${stem}${cExt}` : `${stem}${cExt}`)
    }
    if (CPP_SOURCE_EXTS.has(ext) && (dirRel === 'src' || dirRel.startsWith('src/'))) {
      const sub = dirRel === 'src' ? '' : dirRel.slice(4)
      for (const cExt of companionExts) {
        addIfNotSelf(sub ? `include/${sub}/${stem}${cExt}` : `include/${stem}${cExt}`)
        if (sub) {
          addIfNotSelf(`include/${stem}${cExt}`)
        }
      }
    } else if (
      CPP_HEADER_EXTS.has(ext) &&
      (dirRel === 'include' || dirRel.startsWith('include/'))
    ) {
      const sub = dirRel === 'include' ? '' : dirRel.slice(8)
      for (const cExt of companionExts) {
        addIfNotSelf(sub ? `src/${sub}/${stem}${cExt}` : `src/${stem}${cExt}`)
        if (sub) {
          addIfNotSelf(`src/${stem}${cExt}`)
        }
      }
    }
  }

  return candidates.length > 0
    ? { candidates, importedName: symbolName, searchAllExisting: true }
    : null
}
