// Prefer precise chat file paths over recall: missed link is tolerable, false prose/version tap is broken navigation.

import { parseFileLinkLocation } from '../../../../../src/shared/file-links/file-link-location'
import type { FileLinkExists } from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import {
  decodeNativeChatLiteralFileHref,
  isMarkdownFileLinkPath,
  parseNativeChatLineFragment
} from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import {
  detectTerminalFileUriLinks,
  parseTerminalFileUriDestination
} from '../../../../../src/shared/terminal/links/terminal-file-uri-link'
import { splitAtProseUrlTerminators } from '../../../../../src/shared/text/prose-url-boundary'
import {
  FILE_PATH_CANDIDATE_PATTERN,
  INVALID_CODE_SPAN_NAME_CHAR,
  isValidFilePathLeadingBoundary,
  isValidFilePathTrailingBoundary,
  isValidFileUriLeadingBoundary
} from './markdown-file-path-boundaries'

export type FilePathSegment =
  | { type: 'text'; value: string }
  | { type: 'file'; value: string; path: string }

// Allow explicit source/config extensions, not arbitrary suffixes that match prose abbreviations or domains.
const FILE_EXTENSIONS = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'md',
  'mdx',
  'markdown',
  'txt',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'fish',
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'lock',
  'sql',
  'graphql',
  'gql',
  'proto',
  'xml',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'jfif',
  'gif',
  'webp',
  'bmp',
  'ico',
  'avif',
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'oga',
  'flac',
  'opus',
  'pdf',
  'vue',
  'svelte',
  'astro',
  'dart',
  'ex',
  'exs',
  'erl',
  'lua',
  'pl',
  'r',
  'scala',
  'clj',
  'gradle',
  'dockerfile',
  'gitignore',
  'npmrc'
] as const

const EXTENSION_SET = new Set<string>(FILE_EXTENSIONS)

// Skip overlong inline runs to bound candidate regex scanning.
const MAX_DETECTION_LENGTH = 2000

// Mid-token @ marks email/git URL; segment-leading @scope remains eligible package path.
function hasMidTokenAt(candidate: string): boolean {
  return /[^\\/]@/.test(candidate)
}

// Split trailing numeric :line(:col); preserve Windows drive colons and encoded file: URI colons.
export function splitFilePathLineSuffix(pathText: string): {
  path: string
  line: number | null
  column: number | null
} {
  const literal = decodeNativeChatLiteralFileHref(pathText)
  if (literal) {
    return { path: literal, line: null, column: null }
  }
  if (/^file:\//i.test(pathText)) {
    const fileUri = parseTerminalFileUriDestination(pathText)
    if (fileUri) {
      const hashIndex = pathText.indexOf('#')
      const fragment =
        hashIndex === -1
          ? null
          : parseNativeChatLineFragment(
              pathText.slice(hashIndex + 1),
              isMarkdownFileLinkPath(fileUri.pathText)
            )
      if (fragment) {
        return { path: fileUri.pathText, line: fragment.line, column: fragment.column }
      }
      return { path: fileUri.pathText, line: fileUri.line, column: fileUri.column }
    }
  }
  const parsed = parseFileLinkLocation(pathText)
  if (!parsed || (parsed.line === null && parsed.column === null)) {
    return { path: pathText, line: null, column: null }
  }
  return {
    path: parsed.pathText,
    line: parsed.line,
    column: parsed.column
  }
}

function isOpenablePath(pathText: string): boolean {
  if (pathText.includes('://')) {
    return false
  }
  const { path: candidate } = splitFilePathLineSuffix(pathText)
  if (candidate.includes('://') || hasMidTokenAt(candidate)) {
    return false
  }
  if (!/[\\/]/.test(candidate)) {
    return false
  }
  const lastSeparator = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\'))
  const lastSegment = candidate.slice(lastSeparator + 1)
  const dot = lastSegment.lastIndexOf('.')
  // Require real name.ext in final segment; bare dotfiles lack reliable extension signal.
  if (dot <= 0) {
    return false
  }
  const ext = lastSegment.slice(dot + 1).toLowerCase()
  if (!EXTENSION_SET.has(ext)) {
    return false
  }
  // Reject purely numeric extension so version tails do not become file links.
  if (/^\d+$/.test(ext)) {
    return false
  }
  return true
}

// Remove ./ for clean worktree-relative path; preserve meaningful ../.
export function normalizeFilePath(path: string): string {
  return path.replace(/^\.[\\/]/, '')
}

function detectPlainFilePathSegments(text: string): FilePathSegment[] {
  if (!text) {
    return []
  }
  // Skip regex without dot or separator; all valid non-URI paths need both.
  if (!text.includes('.') || (!text.includes('/') && !text.includes('\\'))) {
    return [{ type: 'text', value: text }]
  }
  const segments: FilePathSegment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  FILE_PATH_CANDIDATE_PATTERN.lastIndex = 0

  while ((match = FILE_PATH_CANDIDATE_PATTERN.exec(text))) {
    const candidate = match[0]
    // Exclude URL remnants, mid-word tails, and partial suffixes after non-ASCII/unspaced folders.
    if (!isValidFilePathLeadingBoundary(text, match.index, candidate)) {
      continue
    }
    if (!isValidFilePathTrailingBoundary(text, match.index + candidate.length, EXTENSION_SET)) {
      continue
    }
    if (!isOpenablePath(candidate)) {
      continue
    }
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, match.index) })
    }
    segments.push({ type: 'file', value: candidate, path: normalizeFilePath(candidate) })
    lastIndex = match.index + candidate.length
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) })
  }
  if (segments.length === 0) {
    return [{ type: 'text', value: text }]
  }
  return segments
}

function detectBareFileUriLinks(text: string) {
  const links: ReturnType<typeof detectTerminalFileUriLinks> = []
  let offset = 0
  // Split at prose punctuation before URI matching so CJK/prose closers like 。 stay plain text.
  splitAtProseUrlTerminators(text).forEach((piece, index) => {
    if (index % 2 === 0 && /file:\//i.test(piece)) {
      for (const link of detectTerminalFileUriLinks(piece)) {
        const startIndex = link.startIndex + offset
        if (!/[\\/]$/.test(link.pathText) && isValidFileUriLeadingBoundary(text, startIndex)) {
          links.push({
            ...link,
            startIndex,
            endIndex: link.endIndex + offset
          })
        }
      }
    }
    offset += piece.length
  })
  return links
}

// Return ordered path/plain-text segments preserving every input character, or one plain segment on no match.
export function detectFilePathSegments(text: string): FilePathSegment[] {
  // Skip scanning above length cap or without a separator; all paths and file URIs need one.
  if (text.length > MAX_DETECTION_LENGTH || (!text.includes('/') && !text.includes('\\'))) {
    return [{ type: 'text', value: text }]
  }
  const fileUriLinks = /file:\//i.test(text) ? detectBareFileUriLinks(text) : []
  if (fileUriLinks.length === 0) {
    return detectPlainFilePathSegments(text)
  }
  const segments: FilePathSegment[] = []
  let lastIndex = 0
  for (const link of fileUriLinks) {
    if (link.startIndex > lastIndex) {
      segments.push(...detectPlainFilePathSegments(text.slice(lastIndex, link.startIndex)))
    }
    segments.push({
      type: 'file',
      value: link.displayText,
      path: link.displayText
    })
    lastIndex = link.endIndex
  }
  if (lastIndex < text.length) {
    segments.push(...detectPlainFilePathSegments(text.slice(lastIndex)))
  }
  return segments.length > 0 ? segments : [{ type: 'text', value: text }]
}

// Inline-code context permits bare known-extension file.ts (with optional line/column) and file: URIs.
export function resolveFilePathCodeSpan(code: string): string | null {
  const trimmed = code.trim()
  if (!trimmed || /\s/.test(trimmed)) {
    return null
  }
  if (/^file:\//i.test(trimmed)) {
    const link = parseTerminalFileUriDestination(trimmed)
    return link && !/[\\/]$/.test(link.pathText) ? trimmed : null
  }
  if (trimmed.includes('://') || hasMidTokenAt(trimmed)) {
    return null
  }
  if (isOpenablePath(trimmed)) {
    return normalizeFilePath(trimmed)
  }
  // Accept clean name.ext with known extension and optional citation tail in separator-less code spans.
  const { path } = splitFilePathLineSuffix(trimmed)
  if (/[\\/]/.test(path)) {
    return null
  }
  const dot = path.lastIndexOf('.')
  if (dot <= 0) {
    return null
  }
  const name = path.slice(0, dot)
  const ext = path.slice(dot + 1).toLowerCase()
  if (!EXTENSION_SET.has(ext) || INVALID_CODE_SPAN_NAME_CHAR.test(name)) {
    return null
  }
  return normalizeFilePath(trimmed)
}

/** Whether a detected `path`, drawn as `displayText`, links: `exists` confirms it, or nothing checks. */
export function detectedFilePathLinks(
  displayText: string,
  path: string,
  exists: FileLinkExists | undefined
): boolean {
  if (!exists) {
    return true
  }
  const { path: pathText, ...location } = splitFilePathLineSuffix(path)
  return exists({ pathText, ...location, startIndex: 0, endIndex: displayText.length, displayText })
}

export function isFilePathCodeSpan(code: string): boolean {
  return resolveFilePathCodeSpan(code) !== null
}
