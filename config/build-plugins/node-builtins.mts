import fs from 'node:fs'
import Module from 'node:module'
import path from 'node:path'
import url from 'node:url'
import util from 'node:util'

export const builtins = new Map<string, object>([
  ['process', process],
  ['console', console],
  ['module', Module],
  ['url', url],
  ['path', path],
  ['fs', fs],
  ['util', util]
])
export const globals = new Set([
  'globalThis',
  'global',
  'Object',
  'Reflect',
  'console',
  'process',
  'module',
  'URL',
  'createRequire'
])
const properties = new Map([
  ['process.env', 'env'],
  ['process.getBuiltinModule', 'getBuiltinModule'],
  ['module.createRequire', 'createRequire'],
  ['module.Module', 'module'],
  ['url.pathToFileURL', 'pathToFileURL'],
  ['url.fileURLToPath', 'fileURLToPath'],
  ['url.URL', 'URL'],
  ['path.join', 'path.join'],
  ['path.resolve', 'path.resolve']
])

export function builtinMember(owner: string, name: string) {
  const object = owner === 'Object' ? Object : owner === 'Reflect' ? Reflect : builtins.get(owner)
  if (name === 'default' && builtins.has(owner)) {
    return owner
  }
  const key = `${owner}.${name}`
  // Inspect known exports without evaluating getters or loading a source-supplied module.
  const descriptor = object && Object.getOwnPropertyDescriptor(object, name)
  return properties.get(key) ?? (descriptor?.value !== undefined ? key : undefined)
}
