import oneC from 'highlight.js/lib/languages/1c'
import { common, createLowlight } from 'lowlight'

export type LowlightInstance = ReturnType<typeof createLowlight>
type CommonLanguageName = keyof typeof common

// Map highlight.js aliases to canonical `common` grammars so grammars register lazily on first highlight.
const COMMON_LANGUAGE_ALIASES = new Map<string, CommonLanguageName>([
  ['ino', 'arduino'],
  ['sh', 'bash'],
  ['zsh', 'bash'],
  ['h', 'c'],
  ['cc', 'cpp'],
  ['c++', 'cpp'],
  ['h++', 'cpp'],
  ['hpp', 'cpp'],
  ['hh', 'cpp'],
  ['hxx', 'cpp'],
  ['cxx', 'cpp'],
  ['cs', 'csharp'],
  ['c#', 'csharp'],
  ['patch', 'diff'],
  ['golang', 'go'],
  ['gql', 'graphql'],
  ['toml', 'ini'],
  ['jsp', 'java'],
  ['js', 'javascript'],
  ['jsx', 'javascript'],
  ['mjs', 'javascript'],
  ['cjs', 'javascript'],
  ['jsonc', 'json'],
  ['kt', 'kotlin'],
  ['kts', 'kotlin'],
  ['pluto', 'lua'],
  ['mk', 'makefile'],
  ['mak', 'makefile'],
  ['make', 'makefile'],
  ['md', 'markdown'],
  ['mkdown', 'markdown'],
  ['mkd', 'markdown'],
  ['mm', 'objectivec'],
  ['objc', 'objectivec'],
  ['obj-c', 'objectivec'],
  ['obj-c++', 'objectivec'],
  ['objective-c++', 'objectivec'],
  ['pl', 'perl'],
  ['pm', 'perl'],
  ['text', 'plaintext'],
  ['txt', 'plaintext'],
  ['py', 'python'],
  ['gyp', 'python'],
  ['ipython', 'python'],
  ['pycon', 'python-repl'],
  ['rb', 'ruby'],
  ['gemspec', 'ruby'],
  ['podspec', 'ruby'],
  ['thor', 'ruby'],
  ['irb', 'ruby'],
  ['rs', 'rust'],
  ['console', 'shell'],
  ['shellsession', 'shell'],
  ['ts', 'typescript'],
  ['tsx', 'typescript'],
  ['mts', 'typescript'],
  ['cts', 'typescript'],
  ['vb', 'vbnet'],
  ['html', 'xml'],
  ['xhtml', 'xml'],
  ['rss', 'xml'],
  ['atom', 'xml'],
  ['xjb', 'xml'],
  ['xsd', 'xml'],
  ['xsl', 'xml'],
  ['plist', 'xml'],
  ['wsf', 'xml'],
  ['svg', 'xml'],
  ['yml', 'yaml']
])

// Grammars referencing embedded subLanguages inside `common`.
const COMMON_SUB_LANGUAGES: Readonly<
  Partial<Record<CommonLanguageName, readonly CommonLanguageName[]>>
> = {
  javascript: ['xml', 'css', 'graphql'],
  markdown: ['xml'],
  'php-template': ['xml', 'php'],
  'python-repl': ['python'],
  shell: ['bash'],
  typescript: ['xml', 'css', 'graphql'],
  xml: ['css', 'javascript'],
  yaml: ['ruby']
}

let lowlightInstance: LowlightInstance | null = null
const getLowlight = (): LowlightInstance => (lowlightInstance ??= createLowlight())

function isCommonLanguageName(language: string): language is CommonLanguageName {
  return Object.hasOwn(common, language)
}

// 1C is shipped separately from Lowlight's common grammar set.
export function resolveMobileGrammarName(language: string): CommonLanguageName | '1c' | null {
  if (language === '1c') {
    return language
  }
  if (isCommonLanguageName(language)) {
    return language
  }
  return COMMON_LANGUAGE_ALIASES.get(language) ?? null
}

function registerGrammarWithDependencies(
  engine: LowlightInstance,
  name: CommonLanguageName,
  visiting = new Set<CommonLanguageName>()
): void {
  if (engine.registered(name) || visiting.has(name)) {
    return
  }
  visiting.add(name)
  engine.register(name, common[name])
  const deps = COMMON_SUB_LANGUAGES[name]
  if (deps) {
    for (const dep of deps) {
      registerGrammarWithDependencies(engine, dep, visiting)
    }
  }
}

export function ensureLowlightLanguage(language: string): LowlightInstance | null {
  const canonical = resolveMobileGrammarName(language)
  if (!canonical) {
    return null
  }
  const engine = getLowlight()
  if (canonical === '1c') {
    if (!engine.registered(canonical)) {
      engine.register(canonical, oneC)
    }
  } else {
    registerGrammarWithDependencies(engine, canonical)
  }
  return engine
}
