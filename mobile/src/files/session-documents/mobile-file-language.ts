import { detectLanguage } from '#shared/editor-language/editor-language-detect'

// Desktop leaves these as plaintext so plugin suggestions apply; mobile has no plugins.
const MOBILE_ONLY_EXT_TO_LANGUAGE = new Map([
  ['.bsl', '1c'],
  ['.ets', 'ets'],
  ['.j2', 'jinja'],
  ['.jinja', 'jinja'],
  ['.jinja2', 'jinja'],
  ['.os', '1c']
])

function fileExtension(filePath: string): string {
  const lastDot = filePath.lastIndexOf('.')
  const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return lastDot > lastSep + 1 ? filePath.slice(lastDot).toLowerCase() : ''
}

export function detectMobileFileLanguage(filePath: string, preferredLanguage?: string): string {
  const normalizedPreferred = preferredLanguage?.trim().toLowerCase()
  if (normalizedPreferred && normalizedPreferred !== 'plaintext') {
    return normalizedPreferred
  }
  const detected = detectLanguage(filePath)
  if (detected !== 'plaintext') {
    return detected
  }
  return MOBILE_ONLY_EXT_TO_LANGUAGE.get(fileExtension(filePath)) ?? 'plaintext'
}

// A Map, not an object: fence tags are agent text, and `constructor` must not resolve.
const LANGUAGE_ALIASES = new Map([
  ['javascriptreact', 'javascript'],
  ['jsx', 'javascript'],
  ['typescriptreact', 'typescript'],
  ['tsx', 'typescript'],
  ['ets', 'typescript'],
  ['arkts', 'typescript'],
  ['smk', 'python'],
  ['snakemake', 'python'],
  ['hml', 'html'],
  ['jinja', 'xml'],
  ['jinja2', 'xml'],
  ['j2', 'xml'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['shellscript', 'bash'],
  ['zsh', 'bash'],
  ['fish', 'bash'],
  ['yml', 'yaml'],
  ['cuda-cpp', 'cpp'],
  ['glimmer-js', 'javascript'],
  ['glimmer-ts', 'typescript'],
  // lowlight has no dotenv grammar; ini covers KEY=value and # comments.
  ['dotenv', 'ini'],
  // HCL assignments, strings and comments use the bundled ini grammar on mobile.
  ['hcl', 'ini'],
  ['objective-c', 'objectivec'],
  // HTML component and template files use the bundled xml grammar, like jinja.
  ['vue', 'xml'],
  ['svelte', 'xml'],
  ['astro', 'xml'],
  ['razor', 'xml'],
  ['handlebars', 'xml'],
  ['liquid', 'xml'],
  ['twig', 'xml'],
  // lowlight has no prisma grammar; graphql covers blocks, fields, strings and attributes.
  ['prisma', 'graphql'],
  // lowlight common has no dockerfile grammar; bash covers comments, strings and RUN lines.
  ['dockerfile', 'bash'],
  ['bsl', '1c'],
  ['onescript', '1c'],
  ['os', '1c']
])

export function mobileSyntaxAlias(language: string): string {
  return LANGUAGE_ALIASES.get(language) ?? language
}
