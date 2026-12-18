import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  auditBuiltCliOutMainEntries,
  auditBuiltOutMainEntries
} from '../../../build-plugins/built-main-entry-isolation'

describe('static module requests on disk', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-built-requests-'))
    mkdirSync(join(dir, 'chunks'))
    writeFileSync(join(dir, 'chunks', 'node-daemon-12345678.js'), 'require("electron")')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it.each([
    'export {} from "./chunks/node-daemon-12345678.js"',
    'export * from "./chunks/node-daemon-12345678.js#private"',
    'import "./chunks/node-daemon-12345678.js?load"',
    'import "./%63hunks/node-daemon-12345678.js?load#private"',
    'import(/* chunk */ "./chunks/node-daemon-12345678.js")',
    'require(/* chunk */ "./chunks/node-daemon-12345678.js")',
    'module["require"]("./chunks/node-daemon-12345678.js")',
    'const load = require("node:module").createRequire(__filename); load("./chunks/node-daemon-12345678.js")',
    'const load = require("module").createRequire(__filename); load(load.resolve("./chunks/node-daemon-12345678.js"))',
    'const { createRequire: make } = require("module"); make(__filename)("./chunks/node-daemon-12345678.js")',
    'const load = module["require"].bind(module); load("./chunks/node-daemon-12345678.js")',
    'function read() { load("./chunks/node-daemon-12345678.js") } const load = require',
    'function read() { let load; load = createRequire(__filename); return load(load.resolve("./chunks/node-daemon-12345678.js")) }',
    'const load = require; switch (mode) {case 0: const load = log} load("./chunks/node-daemon-12345678.js")',
    'let load; ({require: load} = module); load.call(module, "./chunks/node-daemon-12345678.js")',
    'let load; (() => { load = require })(); load("./chunks/node-daemon-12345678.js")',
    'let load; load ??= require; load("./chunks/node-daemon-12345678.js")',
    'let load; [load] = [require]; load("./chunks/node-daemon-12345678.js")',
    'let load; for ([load] of [[require]]) load("./chunks/node-daemon-12345678.js")',
    'let load = require; ((x = (load = log)) => x)(true); load("./chunks/node-daemon-12345678.js")',
    'const find = require.resolve.bind(require, "./chunks/node-daemon-12345678.js"); require(find())',
    'const load = require.bind(null, "./chunks/node-daemon-12345678.js"); load()',
    'const args = ["./chunks/node-daemon-12345678.js"]; require.apply(null, args)',
    '((load) => load("./chunks/node-daemon-12345678.js"))(require)',
    'require(...["./chunks/node-daemon-12345678.js"])',
    'require("./chunks/" + "node-daemon-12345678.js")',
    'const name = "node-daemon-12345678"; import(`./chunks/${name}.js`)',
    'const id = 12345678; import(`./chunks/node-daemon-${id}.js`)',
    'import(new URL("./chunks/node-daemon-12345678.js", import.meta.url))',
    'process.getBuiltinModule("module").createRequire(__filename)("./chunks/node-daemon-12345678.js")',
    'const {createRequire: make} = await import("node:module"); make(import.meta.url)("./chunks/node-daemon-12345678.js")',
    'require(require.resolve("./chunks/node-daemon-12345678.js"))'
  ])('follows a transitive chunk request through %s', (source) => {
    writeFileSync(join(dir, 'cli.js'), 'import "./bridge.js"')
    writeFileSync(join(dir, 'bridge.js'), source)
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
  })

  it.each([
    'let load = require; if (flag) load = safe; else module.exports = () => load(p)',
    'let load = require; switch (x) { case 0: load = safe; break; default: load(p) }',
    'let load = safe; switch (x) { case 0: load = require; default: load(p) }',
    'let load = safe; switch (x) { case 0: load = require; break; default: load = safe } load(p)',
    'const choices = []; module.exports = () => ((load = require) => load(p))(choices.pop())',
    '((load = require) => load(p))(void 0)',
    'const loaders = {}; loaders.main = require; module.exports = () => loaders.main(p)',
    'const loaders = { main: require }; if (flag) loaders.main = safe; else loaders.other = safe; loaders.main(p)',
    'let load = safe; switch (x) { case 0: load = require; if (flag) break; default: load = safe } load(p)',
    'let load = safe; (() => { if (flag) { load = require; return } load = safe })(); load(p)',
    'let load = require; for ([load] of []) {} load(p)'
  ])('retains a reachable loader in %s', (source) => {
    writeFileSync(
      join(dir, 'cli.js'),
      `function safe() {} const p = './chunks/node-daemon-12345678.js'; ${source}`
    )
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
  })

  it.each([
    'let load = safe; if (flag) load = require; else module.exports = () => load(p)',
    'let load = safe; switch (x) { case 0: load = require; break; default: load(p) }',
    'let load = safe; switch (x) { case 0: load = require; default: load = safe } load(p)',
    'function f() { let load = safe; switch (x) { case 0: load = require; return; default: break } load(p) }',
    'let load = safe; if (flag) { load = require; throw Error() } load(p)',
    'const { isAbsolute } = require("node:path"); ((load = require) => load(p))(isAbsolute)',
    'import { isAbsolute } from "node:path"; ((x = require(p)) => x)(isAbsolute)',
    'const loaders = { main: require }; loaders.main = safe; module.exports = () => loaders.main(p)',
    'const loaders = { main: require }; if (flag) loaders.main = safe; else loaders.main = log; loaders.main(p)',
    'let load = require; for ([load] of [[safe]]) module.exports = load(p)'
  ])('excludes an unreachable loader in %s', (source) => {
    writeFileSync(
      join(dir, 'cli.js'),
      `function safe() {} const p = './chunks/node-daemon-12345678.js'; ${source}`
    )
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([])
  })

  it.each(['filename', 'file URL', 'URL object'])(
    'resolves a loader relative to its %s',
    (kind) => {
      const file = join(dir, 'index.js')
      const base =
        kind === 'filename'
          ? JSON.stringify(file)
          : kind === 'file URL'
            ? JSON.stringify(pathToFileURL(file).href)
            : "new URL('../index.js', import.meta.url)"
      mkdirSync(join(dir, 'nested'))
      writeFileSync(
        join(dir, 'nested', 'cli.js'),
        `
        const make = require('node:module').createRequire
        const load = make(${base})
        const alias = load
        const find = alias.resolve.bind(alias, './chunks/node-daemon-12345678.js')
        module.exports = () => require(find())
      `
      )
      expect(auditBuiltCliOutMainEntries(dir, ['nested/cli'])).toEqual([
        'nested/cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
      ])
      expect(auditBuiltOutMainEntries(dir, ['nested/cli'])).toEqual([
        'nested/cli: reaches electron require/import in chunks/node-daemon-12345678.js'
      ])
    }
  )

  it('uses the loader base for a relative request from a nested caller', () => {
    mkdirSync(join(dir, 'nested'))
    writeFileSync(
      join(dir, 'nested', 'cli.js'),
      `
      const base = require('node:path').join(__dirname, '..', 'index.js')
      const load = require('module').createRequire(base)
      module.exports = () => load('./chunks/node-daemon-12345678.js')
    `
    )
    expect(auditBuiltCliOutMainEntries(dir, ['nested/cli'])).toEqual([
      'nested/cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
  })

  it('ignores shadowed and definitely overwritten loaders', () => {
    writeFileSync(
      join(dir, 'cli.js'),
      `
      let load = require
      switch (flag) { case 1: const load = log; load('./chunks/node-daemon-12345678.js') }
      function safe() {}
      const path = './chunks/node-daemon-12345678.js'
      ;((loader = require) => loader(path))(safe)
      ;((x = require(path)) => x)(true)
      if (flag) load = log; else load = safe
      load(path)
      load = require
      switch (flag) { case 1: load = log; break; default: load = safe }
      load(path)
    `
    )
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([])
  })
})
