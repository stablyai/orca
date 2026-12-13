import { detectLanguage } from '../../../../src/shared/editor-language/editor-language-detect'

export function detectMobileFileLanguage(filePath: string, preferredLanguage?: string): string {
  const normalizedPreferred = preferredLanguage?.trim().toLowerCase()
  if (normalizedPreferred && normalizedPreferred !== 'plaintext') {
    return normalizedPreferred
  }
  return detectLanguage(filePath)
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
  // lowlight common has no dockerfile grammar; bash covers comments, strings and RUN lines.
  ['dockerfile', 'bash']
])

export function mobileSyntaxAlias(language: string): string {
  return LANGUAGE_ALIASES.get(language) ?? language
}
