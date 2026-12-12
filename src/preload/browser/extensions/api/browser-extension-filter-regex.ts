/**
 * Regex matcher for browser extension event filters (urlMatches and originAndPathMatches).
 * Chromium matches these with RE2; a JS RegExp would misread RE2 syntax and can backtrack without
 * bound on a page-chosen URL, so patterns are parsed as RE2 and run on a linear-time matcher.
 * A pattern RE2 would reject never matches, as in Chromium.
 */

import { parseFilterRegex } from './browser-extension-filter-regex-parser'
import {
  compileFilterRegex,
  runFilterRegexProgram,
  type FilterRegexProgram
} from './browser-extension-filter-regex-program'

export const MAX_COMPILED_PATTERNS = 256
export const MAX_PATTERN_LENGTH = 4096

type CompiledPattern = FilterRegexProgram | 'rejected'

// Why: listeners come and go for the life of a page, so the cache is an LRU, not a registry.
const compiledPatterns = new Map<string, CompiledPattern>()

const compilePattern = (pattern: string): CompiledPattern => {
  try {
    return compileFilterRegex(parseFilterRegex(pattern))
  } catch {
    return 'rejected'
  }
}

export const matchesBrowserExtensionFilterPattern = (pattern: string, input: string): boolean => {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return false
  }
  let compiled = compiledPatterns.get(pattern)
  if (compiled !== undefined) {
    compiledPatterns.delete(pattern)
  } else {
    compiled = compilePattern(pattern)
    if (compiledPatterns.size >= MAX_COMPILED_PATTERNS) {
      const oldest = compiledPatterns.keys().next()
      if (!oldest.done) {
        compiledPatterns.delete(oldest.value)
      }
    }
  }
  compiledPatterns.set(pattern, compiled)
  return compiled !== 'rejected' && runFilterRegexProgram(compiled, input)
}

/** Test-only inspection of the bounded pattern cache size. */
export const getCompiledFilterPatternCount = (): number => compiledPatterns.size

/** Test-only reset of the bounded pattern cache. */
export const clearCompiledFilterPatterns = (): void => {
  compiledPatterns.clear()
}
