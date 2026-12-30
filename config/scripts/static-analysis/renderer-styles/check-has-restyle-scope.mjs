// Rejects CSS selectors that trigger Blink broad/whole-subtree style invalidations or global matching:
// 1. `:has()` rules that make Blink restyle the anchor's whole subtree on any mutation (#34312).
// 2. `:has()` anchored on document-root, app-shell containers (`:root`, `html`, `body`, `#root`,
//    `.app-layout`, `.app-shell-frame`, `[data-shell-card]`, `[data-workspace-shell-content]`,
//    `[data-app-page-column]`, `[data-app-left-column]`), or a universal subject (no tag, class,
//    id, or attribute): DOM edits inside panes/composers pay broad `:has()` invalidation (#59904).
// 3. Universal sibling combinators (`* + *`, `* ~ *`, `tag + *`, `* + tag`) that register in
//    Blink's universal sibling invalidation set and invalidate siblings (or BODY's entire subtree
//    for `* + *` / `* ~ *`) on document.body insertions/removals (e.g. Radix FocusGuards).
// 4. Universal-subject attribute-descendant rules (`[attr] *`, `:where([attr] *)`) and unscoped
//    `::highlight()` rules, which force Blink to test or compute highlight style on every element.
// Checks Tailwind's compiled output plus plain and listed package stylesheets.
// Not covered: `?inline` imports, template-literal imports, `.js` files, relative node_modules paths.
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  compiledTailwindProblems,
  createToolchain,
  findSheetProblemsCached,
  GIT_MAX_BUFFER,
  isCacheEnabled,
  openHasRestyleScopeCache,
  rendererTreeFingerprint
} from './has-restyle-scope-cache.mjs'

const TAILWIND_ENTRY = 'src/renderer/src/assets/main.css'
// Plain pathspec `*` also matches `/`; files main.css imports are rescanned harmlessly.
const PLAIN_CSS = ['src/renderer/*.css', 'src/shared/*.css']
// Package stylesheets imported from renderer JS (xterm is also compiled in through main.css).
const VENDOR_CSS = [
  '@xterm/xterm/css/xterm.css',
  'katex/dist/katex.min.css',
  'pdfjs-dist/web/pdf_viewer.css'
]
// Accepted baseline findings. pdf.js's sheet stays loaded once the lazy ImageViewer first opens,
// and these anchor on viewer-only widgets (#34312). Existing `[attr] *` rules in main.css
// are grandfathered so no new universal-subject `[attr] *` rules can be added; removing
// any entry here fails the stale-baseline check.
const BASELINE = new Set([
  'pdfjs-dist/web/pdf_viewer.css: .annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton):has([data-canvas-name="checked"]) input:checked',
  'pdfjs-dist/web/pdf_viewer.css: .annotationLayer .buttonWidgetAnnotation:is(.checkBox, .radioButton):has([data-canvas-name="unchecked"]) input:not(:checked)',
  'pdfjs-dist/web/pdf_viewer.css: #addSignatureDialog .mainContainer #addSignatureActionContainer #addSignatureControls #horizontalContainer #addSignatureDescriptionContainer:has(input:disabled) > label',
  'src/renderer/src/assets/main.css (compiled): :root[data-reduce-effects] *',
  'src/renderer/src/assets/main.css (compiled): :root[data-reduce-effects] :before',
  'src/renderer/src/assets/main.css (compiled): :root[data-reduce-effects] :after',
  'src/renderer/src/assets/main.css (compiled): [data-right-sidebar-seam-hover] *',
  'src/renderer/src/assets/main.css (compiled): [data-animation-offscreen] *',
  'src/renderer/src/assets/main.css (compiled): [data-workspace-board-card-pointer-dragging="true"] *',
  'src/renderer/src/assets/main.css (compiled): :root[data-workspace-board-pointer-dragging] *',
  'src/renderer/src/assets/main.css (compiled): [data-workspace-board-card-drag-preview="true"] *',
  'src/renderer/src/assets/main.css (compiled): [data-worktree-sidebar-drag-preview="true"] *'
])
const CSS_IMPORT =
  /(?:\bimport\s*(?:[\w*{}\s,]+?\bfrom\s*)?\(?|@import\s+(?:url\()?)\s*(?:['"]([^'"]+\.css)['"]|([^'"()\s]+\.css)\s*\))/g
const IMPORT_SCAN = ['src/renderer/*.ts', 'src/renderer/*.tsx', ...PLAIN_CSS]
const LS_FILES = ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--']
const GREP_CSS = ['grep', '--no-color', '-lz', '--untracked', '-F', '.css', '--']
// Whole-line comments only: stripping mid-line `//` would eat imports after a URL string.
const COMMENT = /^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm
const SPECIFIC = new Set(['class', 'id', 'attribute'])
const SIBLING_SCOPED = new Set([...SPECIFIC, 'type'])
const SIBLING = new Set(['next-sibling', 'later-sibling'])
const ROOT_SHELL_TYPES = new Set(['html', 'body'])
const ROOT_SHELL_IDS = new Set(['root'])
const ROOT_SHELL_CLASSES = new Set(['app-layout', 'app-shell-frame'])
const ROOT_SHELL_ATTRIBUTES = new Set([
  'data-shell-card',
  'data-workspace-shell-content',
  'data-app-page-column',
  'data-app-left-column'
])

function loadToolchain(root) {
  return createToolchain(root)
}

function splitSelector(selector) {
  const parts = [[]]
  const combinators = []
  for (const component of selector) {
    if (component.type === 'combinator') {
      combinators.push(component.value)
      parts.push([])
    } else {
      parts.at(-1).push(component)
    }
  }
  return { parts, combinators }
}

function compounds(selector) {
  return splitSelector(selector).parts.filter((compound) => compound.length > 0)
}

// Blink's descendant invalidation set keys on the subject's class/id/attribute; without one it is the whole subtree.
function isBroad(compound) {
  return !compound.some(
    (component) =>
      SPECIFIC.has(component.type) ||
      (['is', 'where'].includes(component.kind) &&
        component.selectors.every((branch) => !isBroad(compounds(branch).at(-1) ?? [])))
  )
}

// A compound with no tag, class, id, or attribute (e.g. `*`, `::before`, `:not(...)`).
function isUniversal(compound) {
  return !compound.some(
    (component) =>
      SIBLING_SCOPED.has(component.type) ||
      (['is', 'where'].includes(component.kind) &&
        component.selectors.every((branch) => !isUniversal(compounds(branch).at(-1) ?? [])))
  )
}

// Relative `:has(+ ...)` / `:has(~ ...)` selectors normalize to `:scope + ...`, anchored on `:has()`'s host.
function hasScope(compound) {
  return compound.some(
    (component) => component.type === 'pseudo-class' && component.kind === 'scope'
  )
}

function isUniversalSiblingPair(left, right) {
  if (hasScope(left)) {
    return false
  }
  return (isUniversal(left) && isBroad(right)) || (isBroad(left) && isUniversal(right))
}

// Only `:has(+ x)` / `:has(~ x)` (a leading :scope) stay among siblings; `:has(.a + .b)` starts with a descendant.
function isSiblingOnly(relativeSelectors) {
  return relativeSelectors.every(
    ([first, ...rest]) =>
      first?.type === 'pseudo-class' &&
      first.kind === 'scope' &&
      rest.every((component) => component.type !== 'combinator' || SIBLING.has(component.value))
  )
}

// Root/shell containers wrap the whole document, workspace, or sidebar; drive their state via data attributes.
function isRootShellAnchor(compound) {
  return compound.some(
    (component) =>
      (component.type === 'pseudo-class' && component.kind === 'root') ||
      (component.type === 'type' && ROOT_SHELL_TYPES.has(component.name.toLowerCase())) ||
      (component.type === 'id' && ROOT_SHELL_IDS.has(component.name)) ||
      (component.type === 'class' && ROOT_SHELL_CLASSES.has(component.name)) ||
      (component.type === 'attribute' && ROOT_SHELL_ATTRIBUTES.has(component.name.toLowerCase())) ||
      (component.type === 'pseudo-class' &&
        ['is', 'where'].includes(component.kind) &&
        component.selectors.some((branch) => isRootShellAnchor(compounds(branch).at(-1) ?? [])))
  )
}

function hasHighlightPseudo(compound) {
  return compound.some(
    (component) => component.type === 'pseudo-element' && component.kind === 'highlight-function'
  )
}

function hasAttribute(compound) {
  return compound.some(
    (component) =>
      component.type === 'attribute' ||
      (component.type === 'pseudo-class' &&
        ['is', 'where'].includes(component.kind) &&
        component.selectors.some((branch) => hasAttribute(compounds(branch).at(-1) ?? [])))
  )
}

// `outerSubject` is the rule's final subject when this selector sits inside a non-subject compound, else null.
function visitSelector(
  selector,
  outerSubject,
  outerRootShellAnchor,
  report,
  { hasOuterAncestor = false, outerCompoundUniversal = true, insideFilter = false } = {}
) {
  const { parts: rawParts, combinators } = splitSelector(selector)
  for (let index = 0; index < combinators.length; index++) {
    if (!SIBLING.has(combinators[index])) {
      continue
    }
    const left = rawParts[index]
    const right = rawParts[index + 1]
    if (left.length > 0 && right.length > 0 && isUniversalSiblingPair(left, right)) {
      report()
    }
  }
  const parts = rawParts.filter((compound) => compound.length > 0)
  const lastCompound = parts.at(-1)
  if (lastCompound && !insideFilter && !outerSubject && outerCompoundUniversal) {
    // Unscoped `::highlight()` (no ancestor container and no tag/class/id/attr on its compound).
    if (
      hasHighlightPseudo(lastCompound) &&
      !hasOuterAncestor &&
      parts.length === 1 &&
      isUniversal(lastCompound)
    ) {
      report()
    }
    // Universal-subject `[attr] *` descendant rule (excludes scoped `::highlight()`).
    if (
      parts.length > 1 &&
      isUniversal(lastCompound) &&
      !hasHighlightPseudo(lastCompound) &&
      combinators.at(-1) === 'descendant' &&
      hasAttribute(rawParts.at(-2) ?? [])
    ) {
      report()
    }
  }
  parts.forEach((compound, index) => {
    const isLast = index === parts.length - 1
    const subject = isLast ? outerSubject : (outerSubject ?? parts.at(-1))
    const rootShellAnchor = isRootShellAnchor(compound) || (isLast && outerRootShellAnchor)
    const compoundUniversal = isUniversal(compound) && (!isLast || outerCompoundUniversal)
    const hasAncestor = hasOuterAncestor || index > 0
    for (const component of compound) {
      // `:host(<selector>)` holds one selector, not a list, and is outside the light DOM.
      if (component.type !== 'pseudo-class' || component.kind === 'host') {
        continue
      }
      if (component.kind === 'has') {
        if (
          rootShellAnchor ||
          compoundUniversal ||
          (subject && isBroad(subject) && !isSiblingOnly(component.selectors))
        ) {
          report()
        }
        component.selectors.forEach((nested) =>
          visitSelector(nested, null, false, report, {
            hasOuterAncestor: false,
            outerCompoundUniversal: false,
            insideFilter: true
          })
        )
        continue
      }
      // :is()/:where()/:not()/:nth-child(of) arguments match this same element, so they keep its context.
      const isMatchList = ['is', 'where'].includes(component.kind)
      for (const nested of [...(component.selectors ?? []), ...(component.of ?? [])]) {
        visitSelector(nested, subject, rootShellAnchor, report, {
          hasOuterAncestor: hasAncestor,
          outerCompoundUniversal: compoundUniversal,
          insideFilter: insideFilter || !isMatchList
        })
      }
    }
  })
}

// Top-level commas only; escapes and brackets in Tailwind class names stay intact.
function splitSelectorList(text) {
  const parts = ['']
  let depth = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '\\') {
      parts[parts.length - 1] += text.slice(index, index + 2)
      index++
      continue
    }
    depth += '(['.includes(char) ? 1 : ')]'.includes(char) ? -1 : 0
    if (char === ',' && depth === 0) {
      parts.push('')
    } else {
      parts[parts.length - 1] += char
    }
  }
  return parts.map((part) => part.trim().replace(/\s+/g, ' '))
}

/** Selectors that cause whole-subtree restyles (`:has()` or universal sibling); nesting is lowered first. */
export function findHasRestyleProblems(css, { lightningcss } = loadToolchain(process.cwd())) {
  const lowered = lightningcss.transform({
    filename: 'input.css',
    code: Buffer.from(css),
    include: lightningcss.Features.Nesting,
    errorRecovery: true
  })
  const problems = new Set()
  const flat = lowered.code.toString()
  const lines = flat.split('\n')
  lightningcss.transform({
    filename: 'flat.css',
    code: Buffer.from(flat),
    errorRecovery: true,
    visitor: {
      Rule: {
        style(rule) {
          rule.value.selectors.forEach((selector, index) =>
            visitSelector(selector, null, false, () => {
              // Selector text only for findings: slicing the sheet per rule dominated the runtime.
              const { line, column } = rule.value.loc
              const tail = lines.slice(line).join('\n')
              const texts = splitSelectorList(tail.slice(column - 1, tail.indexOf('{', column - 1)))
              problems.add(texts[index] ?? texts.join(', '))
            })
          )
        }
      }
    }
  })
  return [...problems]
}

/** Tailwind's build of `css` as Vite would emit it, scanning `scanBase` for candidates. */
export async function compileTailwind(
  css,
  { base, scanBase, toolchain = loadToolchain(process.cwd()) }
) {
  const { tailwind, oxide } = toolchain
  const compiler = await tailwind.compile(css, { base, onDependency() {} })
  // A null root means auto-detection from `scanBase`; `source(none)` turns scanning off.
  const autoSource = { base: scanBase, pattern: '**/*', ...compiler.root, negated: false }
  const detected = compiler.root === 'none' ? [] : [autoSource]
  const scanner = new oxide.Scanner({ sources: [...detected, ...compiler.sources] })
  return compiler.build(scanner.scan())
}

// Tracked plus untracked-but-not-ignored paths, so local work is checked before it is staged.
function gitPaths(root, args) {
  return execFileSync('git', ['-c', 'submodule.recurse=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER
  })
    .split('\0')
    .filter((file) => file && file !== TAILWIND_ENTRY && existsSync(path.join(root, file)))
}

function extractCssSpecifiers(source, specifiers) {
  for (const [, quoted, unquoted] of source.replace(COMMENT, '').matchAll(CSS_IMPORT)) {
    specifiers.add(quoted ?? unquoted)
  }
}

function rendererCssSpecifiers(root, rendererFp, cache) {
  const key = rendererFp ? hash('sha256', `vendor-renderer\0${rendererFp}`) : null
  const cached = key ? cache.get(key) : undefined
  if (cached) {
    return cached
  }
  const specifiers = new Set()
  // git grep prefilters ~15k renderer files; reading each one dominated the runtime.
  for (const file of gitPaths(root, [...GREP_CSS, ...IMPORT_SCAN.slice(0, 3)])) {
    extractCssSpecifiers(readFileSync(path.join(root, file), 'utf8'), specifiers)
  }
  const list = [...specifiers]
  if (key && rendererTreeFingerprint(root) === rendererFp) {
    cache.set(key, list)
  }
  return list
}

// Package CSS that renderer TS/TSX imports or a plain stylesheet @imports; main.css compiles its own.
function unlistedVendorImports(root, sharedPlainSources, rendererFp, cache) {
  const specifiers = new Set(rendererCssSpecifiers(root, rendererFp, cache))
  for (const { css } of sharedPlainSources) {
    extractCssSpecifiers(css, specifiers)
  }
  return [...specifiers]
    .filter((specifier) => !/^(?:\.|\/|@\/)/.test(specifier) && !VENDOR_CSS.includes(specifier))
    .sort()
}

export async function main(root = process.cwd()) {
  const toolchain = createToolchain(root)
  const cache = openHasRestyleScopeCache(root, import.meta.filename, toolchain)
  try {
    const rendererFp = isCacheEnabled() ? rendererTreeFingerprint(root) : null
    const plainSources = gitPaths(root, [...LS_FILES, ...PLAIN_CSS]).map((file) => ({
      name: file,
      css: readFileSync(path.join(root, file), 'utf8')
    }))
    const sharedPlainSources = plainSources.filter(({ name }) => name.startsWith('src/shared/'))
    const unlisted = unlistedVendorImports(root, sharedPlainSources, rendererFp, cache)
    if (unlisted.length > 0) {
      console.error(`Add renderer-imported stylesheets to VENDOR_CSS: ${unlisted.join(', ')}`)
      return 1
    }
    const resolveVendor = createRequire(path.join(root, 'src/renderer/src/main.tsx')).resolve
    const entry = path.join(root, TAILWIND_ENTRY)
    const vendorSources = VENDOR_CSS.map((specifier) => ({
      name: specifier,
      css: readFileSync(resolveVendor(specifier), 'utf8')
    }))
    const findProblems = (css) => findHasRestyleProblems(css, toolchain)
    const compiledFindings = (
      await compiledTailwindProblems({
        root,
        entry,
        toolchain,
        rendererFp,
        cache,
        findProblems
      })
    ).map((selector) => `${TAILWIND_ENTRY} (compiled): ${selector}`)
    const sheetFindings = [...plainSources, ...vendorSources].flatMap(({ name, css }) =>
      findSheetProblemsCached(css, findProblems, cache).map((selector) => `${name}: ${selector}`)
    )
    const all = [...compiledFindings, ...sheetFindings]
    const stale = [...BASELINE].filter((entry) => !all.includes(entry))
    if (stale.length > 0) {
      console.error(`Remove stale BASELINE entries:\n- ${stale.join('\n- ')}`)
      return 1
    }
    const findings = all.filter((finding) => !BASELINE.has(finding))
    if (findings.length > 0) {
      console.error(`Renderer restyle-scope check failed with ${findings.length} finding(s):`)
      for (const finding of findings) {
        console.error(`- ${finding}`)
      }
      console.error(
        'Avoid (1) `:has()` followed by a combinator into a subject with no class, id or attribute ' +
          "(#34312 — give the subject a class, e.g. [[class~='group/x']:has(…)_&]:… instead of group-has-*), " +
          '(2) `:has()` anchored on root/app-shell containers (`:root`, `html`, `body`, `#root`, ' +
          '`.app-layout`, `.app-shell-frame`, `[data-shell-card]`, `[data-workspace-shell-content]`, ' +
          '`[data-app-page-column]`, `[data-app-left-column]`) or a universal subject (expose React data attributes instead), ' +
          '(3) universal sibling combinators (`* + *`, `* ~ *`, `tag + *`, `* + tag`), which ' +
          "register in Blink's universal sibling invalidation set and trigger sibling/BODY-subtree " +
          'restyles on document.body insertions (scope siblings with a class or data attribute), ' +
          'and (4) universal-subject `[attr] *` rules or unscoped `::highlight()` rules (scope under a container or class).'
      )
      return 1
    }
    console.log(
      `Renderer restyle-scope check passed (${1 + plainSources.length + vendorSources.length} stylesheets).`
    )
    return 0
  } finally {
    cache.save()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // An uninstalled VENDOR_CSS package surfaces as Node's "Cannot find module" message.
  process.exit(await main().catch((error) => (console.error(error.message), 1)))
}
