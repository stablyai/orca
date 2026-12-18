import { RuleTester } from 'oxlint/plugins-dev'
import { describe, it } from 'vitest'
import plugin from './host-env-bootstrap-guard.mjs'

RuleTester.describe = describe
RuleTester.it = it
const tester = new RuleTester()
const entry = 'host-process-bootstrap-entry-only'
const mutation = 'no-top-level-process-env-mutation'

function checkBoth(name, valid, invalid) {
  for (const ext of ['ts', 'tsx']) {
    const filename = `src/main/ipc/pty/host-env/module.${ext}`
    describe(ext, () => {
      tester.run(name, plugin.rules[name], {
        valid: valid.map((code) => ({ filename, code })),
        invalid: invalid.map((code) => ({ filename, code, errors: 1 }))
      })
    })
  }
}

checkBoth(
  entry,
  [
    "import /* shared */ type { Token } from './host-process-bootstrap'",
    "import { type /* only */ Token } from './host-process-bootstrap'",
    "export /* shared */ type { Token } from './host-process-bootstrap'",
    "export { type /* only */ Token } from './host-process-bootstrap'",
    "export type * from './host-process-bootstrap'",
    "import { assertLiveHostProcessBootstrap, type HostProcessBootstrap } from './host-process-token'",
    "import { other } from './host-process-bootstrap-test-helper'",
    "import { withHostProcessBootstrap } from './other/host-process-bootstrap'; withHostProcessBootstrap()",
    "function safe(){}; ((load = require) => load('./host-process-bootstrap'))(safe)",
    "((x = require('./host-process-bootstrap')) => x)(true)",
    "import { isAbsolute } from 'node:path'; ((load = require) => load('./host-process-bootstrap'))(isAbsolute)",
    "const { isAbsolute } = require('node:path'); ((load = require) => load('./host-process-bootstrap'))(isAbsolute)",
    "let load = log; if (flag) load = require; else module.exports = () => load('./host-process-bootstrap')",
    "const loaders = { main: require }; loaders.main = log; loaders.main('./host-process-bootstrap')",
    "function f() { let load = log; switch (x) { case 0: load = require; return; default: break } load('./host-process-bootstrap') }",
    "const p = './host-process-bootstrap'; log(p)",
    "const p = './host-process-bootstrap'; function read(p) { require(p) }",
    "const p = './host-process-bootstrap'; for (const p = './other'; ready;) require(p)",
    "const load = createRequire(import.meta.url); { const load = logger; load('./host-process-bootstrap') }",
    "function f(require) { require('./host-process-bootstrap') }",
    "const module = logger; module.require('./host-process-bootstrap')",
    "require.resolve('./host-process-bootstrap')",
    "const load = require; switch (mode) { case 0: const load = log; load('./host-process-bootstrap') }",
    "let load = require; load = logger; load('./host-process-bootstrap')",
    'function withHostProcessBootstrap() {} withHostProcessBootstrap()',
    "import { withHostProcessBootstrap } from './fake'; withHostProcessBootstrap()",
    "const load = makeLogger().bind(null); load('./host-process-bootstrap')"
  ],
  [
    "import './host-process-bootstrap'",
    "import * as host from '@/main/ipc/pty/host-env/host-process-bootstrap.js'",
    "import { withHostProcessBootstrap as enter } from './host-process-bootstrap.ts?loader'",
    "import { assertLiveHostProcessBootstrap } from './host-process-bootstrap'",
    "import { withLiveHostProcessToken } from './host-process-token'",
    "import host = require('./host-process-bootstrap')",
    "export * from './host-process-bootstrap'",
    "export /* shared */ { type Token, withHostProcessBootstrap as enter } from './host-process-bootstrap'",
    "export { withHostProcessBootstrap as enter } from './host-process-bootstrap'",
    "withHostProcessBootstrap('daemon-entry', callback)",
    'import(`./host-process-bootstrap`)',
    "const path = './host-process-bootstrap'; const alias = path; await import((alias satisfies string)!)",
    "const choices = []; module.exports = () => ((load = require) => load('./host-process-bootstrap'))(choices.pop())",
    "let load = require; if (flag) load = log; else module.exports = () => load('./host-process-bootstrap')",
    "const loaders = {}; loaders.main = require; module.exports = () => loaders.main('./host-process-bootstrap')",
    "require('./host-process-bootstrap')",
    "function read() { let load; load = createRequire(__filename); return load('./host-process-bootstrap') }",
    "function read() { let load; ({require: load} = module); load.call(module, './host-process-bootstrap') }",
    "function read() { require(path) } let path; path = './host-process-bootstrap'; read()",
    "let load; [load] = [require]; switch (mode) { case 0: const load = log } load('./host-process-bootstrap')",
    "const find = require.resolve.bind(require, './host-process-bootstrap'); require(find())",
    "const load = require.bind(null, './host-process-bootstrap'); load()",
    "require(...['./host-process-bootstrap'])",
    "require('./host-' + 'process-' + 'bootstrap.ts')",
    'const part = "process"; import(`./host-${part}-bootstrap.js`)',
    "import(new URL('./host-process-bootstrap.js', import.meta.url).href)",
    "import(new URL('./%68ost-process-bootstrap.ts', import.meta.url))",
    "import('./%68ost-process-bootstrap.ts')",
    "import(new URL('./host-process-bootstrap.ts', require('node:url').pathToFileURL(__filename)))",
    "process.getBuiltinModule('node:module').createRequire(__filename)('./host-process-bootstrap.ts')",
    "const {createRequire: make} = await import('module'); make(import.meta.url)('./host-process-bootstrap')",
    "require(require.resolve('./host-process-bootstrap'))",
    "module['require']('./host-process-bootstrap')",
    "module['require'].bind(module)('./host-process-bootstrap')",
    "const path = './host-process-bootstrap'; const b = path; const c = b; require(c)",
    "const load = require; load.apply(null, ['./host-process-bootstrap'])",
    "const load = module.require.bind(module); load.call(null, './host-process-bootstrap')",
    "import { createRequire } from 'node:module'; const make = createRequire; make(import.meta.url)('./host-process-bootstrap.ts')",
    "import { createRequire as make } from 'module'; const load = make(import.meta.url); load('./host-process-bootstrap')",
    "import * as mod from 'node:module'; mod['createRequire'](import.meta.url)('./host-process-bootstrap')",
    "require('node:module')['createRequire'](__filename)('./host-process-bootstrap')",
    "const { createRequire: make } = require('module'); make(__filename)('./host-process-bootstrap')",
    "const make = createRequire.bind(null); const req = make(import.meta.url); req(req.resolve('./host-process-bootstrap'))",
    "export const req = createRequire(import.meta.url); const load = (req.bind)(null); const alias = load; alias('./host-process-bootstrap')",
    "function read() { load(path) } const path = './host-process-bootstrap'; const load = require"
  ]
)

checkBoth(
  mutation,
  [
    'let e = {}; switch (x) { case 0: e = process.env; break; default: delete e.X }',
    'let e = {}; switch (x) { case 0: e = process.env; default: e = {} } delete e.X',
    'let e = {}; if (flag) { e = process.env; throw Error() } delete e.X',
    'const child = { env: process.env }; child.env = { ...child.env }; delete child.env.X',
    'const c = { env: process.env }; if (x) c.env = {}; else c.env = { ...c.env }; delete c.env.X',
    '((x = delete process.env.X) => x)(process.pid)',
    'let e = process.env; for ([e] of [[{}]]) delete e.X',
    'const env = { ...process.env }; delete env.X',
    'let env = process.env; ({env} = {env: {...env}}); delete env.X',
    '((e) => { e = {...e}; delete e.X })(process.env)',
    '((x = delete process.env.X) => x)(true)',
    'function safe() {} ((x = delete process.env.X) => x)(safe)',
    'let e = process.env; switch (flag) {case true: e = {}; break; default: e = {...e}} delete e.X',
    'let e = {}; ((x = (e = process.env)) => x)(true); delete e.X',
    'let e = process.env; if (flag) e = {}; else e = {...e}; delete e.X',
    'let e = {}; if (flag) e = process.env; else delete e.X',
    '(function(x = delete process.env.X) {}).apply(null, [false])',
    '(({x = delete process.env.X}) => x)({x: null})',
    '((e = process.env) => delete e.X)(...[{...process.env}])',
    "const later = Reflect.deleteProperty.bind(null, process.env, 'X')",
    "Reflect.apply(Reflect.deleteProperty, null, [{...process.env}, 'X'])",
    "const patch = { title: 'orca' }; Object.assign(process, {...patch})",
    'function claimHostMallocTunables() {} claimHostMallocTunables()',
    'function withHostProcessBootstrap() {} withHostProcessBootstrap()',
    "import { claimHostMallocTunables } from './other/host-malloc-tunables'; claimHostMallocTunables()",
    "import { withHostProcessBootstrap } from './other/host-process-bootstrap'; withHostProcessBootstrap()",
    "const h = require('./other/inherited-orca-identity-env'); h.dropInheritedOrcaIdentityEnv()",
    "const helpers = require('./other'); helpers.dropInheritedOrcaIdentityEnv()",
    'let e = process.env; e = { ...e }; delete e.X',
    'Object.assign({}, process.env)',
    "Reflect.set({}, 'X', process.env)",
    "Object.defineProperty({}, 'env', { value: process.env })",
    "Object.assign(process, { title: 'orca' })",
    "import process from './fake'; delete process.env.X",
    'const process = { env: { ...globalThis.process.env } }; delete process.env.X',
    "import { env } from 'process'; if (ready) { const env = {}; delete env.X }",
    "import { env } from 'node:process'; const children = { pane: { ...env } }; for (const [, env] of Object.entries(children)) delete env.ORCA_PANE_KEY",
    "import { env } from 'process'; for (const {env} of [{env: {...process.env}}]) delete env.X",
    "import { env } from 'process'; for (const env in children) delete env.X",
    "import { env } from 'process'; for (const env = {}; ready;) delete env.X",
    "import { env } from 'process'; try {} catch (env) { delete env.X }",
    "import { env } from 'process'; (([env]) => delete env.X)([{...env}])",
    "import { env } from 'process'; (({env}) => delete env.X)({env:{...env}})",
    "import { env } from 'process'; ((other, env) => delete env.X)(env, {})",
    '((e = process.env) => delete e.X)({})',
    '((process) => { const p = process; delete p.env.X })({env: {}})',
    'function main() { (() => { delete process.env.X })() }',
    'defer(() => delete process.env.X)',
    'const later = (function () { delete process.env.X }).bind(null)',
    '(() => { const later = () => { delete process.env.X } })()',
    '(function* () { delete process.env.X })()',
    'class C { public /* static */ x = delete process.env.X }',
    'class C { static = delete process.env.X }',
    'class C { method(arg = delete process.env.X) { delete process.env.Y } }',
    'class C { static run() { delete process.env.X } }',
    'function start() { withHostProcessBootstrap(kind, fn); claimHostMallocTunables(host) }'
  ],
  [
    'delete process.env.X',
    'let e = process.env; switch (x) { case 0: e = { ...e }; break; default: delete e.X }',
    'let e = {}; switch (x) { case 0: e = process.env; default: delete e.X }',
    'let e = {}; switch (x) { case 0: e = process.env; break; default: e = {} } delete e.X',
    "const child = { env: {} }; child['env'] = process.env; delete child.env.X",
    'const c = { env: process.env }; if (x) c.env = {}; else c.other = {}; delete c.env.X',
    '((x = delete process.env.X) => x)([].pop())',
    'let e = process.env; ((x = (e = {})) => x)([].pop()); delete e.X',
    'let e = process.env; for ([e] of []) {} delete e.X',
    'let e = {}; switch (x) { case 0: e = process.env; if (flag) break; default: e = {} } delete e.X',
    'let e = {}; (() => { if (flag) { e = process.env; return } e = {} })(); delete e.X',
    'let e = process.env; ((x = (e = {})) => x)(process.env.FLAG); delete e.X',
    'let e; e = process.env; delete e.X',
    'const e = process.env.CLONE ? {...process.env} : process.env; delete e.X',
    'const e = custom || process.env; delete e.X',
    'const p = flag ? process : {env: {}}; delete p.env.X',
    'let e = process.env; if (flag) e = {...e}; delete e.X',
    'let e = process.env; switch (flag) {case true: e = {}} delete e.X',
    'let e = process.env; ((x = (e = {})) => x)(flag ? true : undefined); delete e.X',
    'let e = {}; if (flag) e = process.env; else e = {}; delete e.X',
    'let e; ({env: e} = process); delete e.X',
    'let e; for ([e] of [[process.env]]) delete e.X',
    'let e; for (e of [process.env]) delete e.X',
    '((e) => { e = process.env; delete e.X })({})',
    '((e) => { ({env:e} = process); delete e.X })({})',
    '(function(this: NodeJS.ProcessEnv) { delete this.X }).call(process.env)',
    '(function() { delete this.X }).apply(process.env, [])',
    '(function() { delete this.X }).bind(process.env)()',
    '((e) => delete e.X).bind(null, process.env)()',
    '((e) => delete e.X)(...[process.env])',
    '((e = process.env) => delete e.X)(void 0)',
    '((x = delete process.env.X) => x)(undefined)',
    "Reflect.deleteProperty.bind(null, process.env)('X')",
    "Reflect.apply(Reflect.deleteProperty, null, [process.env, 'X'])",
    'const patch = {env: {}}; Object.assign(process, {...patch})',
    "delete process.getBuiltinModule('node:process').env.X",
    "delete (await import('process')).env.X",
    "const p = require('pro' + 'cess'); delete p.env.X",
    "const del = Reflect.deleteProperty.bind(null, process.env); Reflect.apply(del, null, ['X'])",
    'process.env = {}',
    'process.env.X ??= "1"',
    'process.env[key] ||= "2"',
    'globalThis.process["env"].X &&= "3"',
    'process.env.X++',
    'delete process.env?.X',
    'delete process?.env.X',
    '({ x: process.env.X } = next)',
    '[process.env.X] = next',
    "import { default as p } from 'node:process'; delete p.env.X",
    "import proc from 'process'; export const { env: vars = {} } = proc; delete vars.X",
    "import * as p from 'process'; delete p.env.X",
    "import { env as vars } from 'node:process'; const e = vars; delete e.X",
    'const e = require("node:process").env; delete e.X',
    "const { env } = require('process'); delete env.X",
    'const p = process; const e = p.env; export const alias = e; delete alias.X',
    "import { env } from 'process'; try {} catch (env) {} delete env.X",
    'const e = process.env; ((env) => delete env.X)(e)',
    '((env = process.env) => delete env.X)()',
    '((a,b,e) => delete e.X)(0,0,process.env)',
    '((a,{env}) => delete env.X)(0,process)',
    '(([e]) => delete e.X)([process.env])',
    '((p) => { const e = p.env; delete e.X })(process)',
    '(function (e) { delete e.X }).call(null, process.env)',
    '(function (e) { delete e.X }).apply(null, [process.env])',
    '(() => { const { env: vars } = process; if (ready) delete vars.X })()',
    'for (const env of [process.env]) delete env.X',
    'const envs = { pane: process.env }; for (const [, env] of Object.entries(envs)) delete env.X',
    'for (const env of Object.values({ pane: process.env })) delete env.X',
    'for (const {env} of [process]) delete env.X',
    'for (const [, env] of [[0, process.env]]) delete env.X',
    'for (const env = process.env; ready;) delete env.X',
    'for (process.env.X of values) {}',
    'for (process.env.X in obj) {}',
    'class C { static { delete process.env.X } }',
    'class C { public /* memo */ static x = delete process.env.X }',
    'class C { [process.env.X = "1"]() {} }',
    'class C { [delete process.env.X] = 1 }',
    "Object['assign'](process.env, next)",
    '(Object.assign)(/* target */ (process.env satisfies object)!, next)',
    "Object.defineProperty(process.env, 'X', descriptor)",
    'Object.defineProperties(process.env, descriptors)',
    "Reflect['deleteProperty'](process.env, 'X')",
    "Reflect.set(process.env, 'X', '1')",
    "Reflect.defineProperty(process.env, 'X', descriptor)",
    "Reflect.set(process, 'env', {})",
    "Object.defineProperty(process, 'env', { value: {} })",
    "Object.defineProperties(process, {['env']: descriptor})",
    'Object.assign(process, {env: {}})',
    "const method = 'set'; const key = 'env'; Reflect[method](process, key, {})",
    'dropInheritedOrcaIdentityEnv(host)',
    'claimHostMallocTunables(host)',
    "import * as malloc from '../../../memory/host-malloc-tunables'; malloc.claimHostMallocTunables(host)",
    "const {dropInheritedOrcaIdentityEnv: drop} = require('./host-process-bootstrap'); drop(host)",
    "withHostProcessBootstrap('daemon-entry', callback)",
    "import { claimHostMallocTunables as claim } from '../../../memory/host-malloc-tunables'; claim(host)"
  ]
)

tester.run(entry, plugin.rules[entry], {
  valid: [
    'src/main/daemon/daemon-entry.ts',
    'src/main/daemon/daemon-relay-entry.ts',
    'src/main/orcad/main.ts',
    'src/main/ipc/pty/host-env/host-process-bootstrap.ts',
    'src/main/host.test.ts',
    'tests/bootstrap.ts'
  ].map((filename) => ({
    filename,
    code: "import '@/main/ipc/pty/host-env/host-process-bootstrap'"
  })),
  invalid: [
    {
      filename: 'src/main/daemon/other.ts',
      code: "import '../ipc/pty/host-env/host-process-bootstrap'",
      errors: 1
    }
  ]
})

tester.run(mutation, plugin.rules[mutation], {
  valid: [
    ...[
      'src/cli/runtime/app-launch/packaged-cli-interpreter.ts',
      'src/main/plugins/workers/plugin-host-entry.ts',
      'src/main/updater/serve-update-handoff.ts',
      'src/main/orcad/host-lifecycle/orcad-lifecycle.ts'
    ].map((filename) => ({ filename, code: 'delete process.env.X' })),
    {
      filename: 'view.tsx',
      code: 'const view = <button onClick={() => { delete process.env.X }} />'
    }
  ],
  invalid: [
    {
      filename: 'view.tsx',
      code: 'const view = <span>{(() => delete process.env.X)()}</span>',
      errors: 1
    },
    { filename: 'module.ts', code: 'delete (<NodeJS.ProcessEnv>process.env).X', errors: 1 }
  ]
})
