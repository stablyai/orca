import { createRequire } from 'node:module'

let compiler
export function getTypeScript() {
  return (compiler ??= createRequire(import.meta.url)('typescript-api'))
}
