import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RuleTester } from 'oxlint/plugins-dev'
import { describe, it } from 'vitest'
import plugin from './host-env-bootstrap-guard.mjs'

RuleTester.describe = describe
RuleTester.it = it
const tester = new RuleTester()
const dir = 'src/main/ipc/pty/host-env'
const filename = `${dir}/shared.ts`
const cli = 'src/cli/runtime/app-launch/packaged-cli-interpreter.ts'

function loadFrom(filename, base) {
  const code = `import { createRequire } from 'node:module'; createRequire(${JSON.stringify(base)})('./host-process-token.ts')`
  return { filename, cwd: process.cwd(), code }
}

function check(rule, valid, invalid) {
  const example = (input) => (typeof input === 'string' ? { filename, code: input } : input)
  tester.run(rule, plugin.rules[rule], {
    valid: valid.map(example),
    invalid: invalid.map((input) => ({ ...example(input), errors: 1 }))
  })
}

check(
  'host-process-bootstrap-entry-only',
  [
    "import type { Token } from './host-process-bootstrap'",
    "import { type Token } from './host-process-token'",
    "export /* shared */ type { Token } from './host-process-bootstrap'",
    "export { type Token } from './host-process-token'",
    "export type * from './host-process-bootstrap'",
    "import type host = require('./host-process-token')",
    "import './other/host-process-bootstrap'",
    "require.resolve('./host-process-token.ts')",
    "function read(module) { module.require('./host-process-token') }",
    "function read(require) { require(require.resolve('./host-process-token')) }",
    "function read(require) { const { createRequire } = require('module'); createRequire(__filename)('./host-process-token') }",
    "const { createRequire } = require('module'); function read(createRequire) { createRequire(__filename)('./host-process-token') }",
    "function read(require) { require('./host-process-bootstrap') }",
    "function read(require) { require('node:module').createRequire(__filename)('./host-process-token.ts') }",
    "import { createRequire } from 'module'; const load = createRequire(import.meta.url); function read(load) { load('./host-process-token') }",
    loadFrom(filename, pathToFileURL(cli).href),
    ...[
      'src/main/daemon/daemon-entry.ts',
      'src/main/daemon/daemon-relay-entry.ts',
      'src/main/orcad/main.ts',
      `${dir}/host-process-bootstrap.ts`,
      `${dir}/host-process-token.ts`,
      'src/main/host.test.ts',
      'tests/bootstrap.ts'
    ].map((filename) => ({
      filename,
      code: "import '@/main/ipc/pty/host-env/host-process-bootstrap'"
    })),
    "import { createRequire } from 'other'; createRequire(__filename)('./host-process-token')",
    "import { createRequire } from 'node:module'; function read(createRequire) { createRequire(__filename)('./host-process-token') }"
  ],
  [
    "import './host-process-bootstrap'",
    "module.require('./host-process-token.ts')",
    "require(require.resolve('./host-process-token.ts'))",
    "const { createRequire } = require('node:module'); createRequire(__filename)('./host-process-token.ts')",
    "const { createRequire: make } = require('module'); const load = make(__filename); load('./host-process-bootstrap')",
    "require('node:module').createRequire(__filename)('./host-process-token.ts')",
    "require('module').createRequire(__filename)('./host-process-bootstrap')",
    "import { createRequire } from 'module'; const load = createRequire(import.meta.url); load('./host-process-token.ts')",
    loadFrom(cli, pathToFileURL(filename).href),
    loadFrom(cli, resolve(filename)),
    "import { createRequire } from 'node:module'; createRequire(__filename)('./host-process-token.ts')",
    "import { createRequire as load } from 'module'; load(import.meta.url)(`./host-process-bootstrap`)",
    "import * as mod from 'node:module'; mod.createRequire(__filename)('./host-process-token')",
    "import * as host from '@/main/ipc/pty/host-env/host-process-token.js'",
    "import { assertLiveHostProcessBootstrap } from './host-process-token'",
    "import host = require('./host-process-bootstrap')",
    "export * from './host-process-bootstrap'",
    "export {} from './host-process-token'",
    "export { type Token, withHostProcessBootstrap as enter } from './host-process-bootstrap'",
    "function load() { return require('./nested/../host-process-token') }",
    'import(`./%68ost-process-bootstrap.ts?q#h`)',
    {
      filename,
      cwd: process.cwd(),
      code: `import(${JSON.stringify(pathToFileURL(`${dir}/host-process-token.js`).href)})`
    },
    {
      filename: 'src/shared/runtime/host-malloc-tunables.ts',
      code: "import { withLiveHostProcessToken } from '../../main/ipc/pty/host-env/host-process-token'"
    }
  ]
)

check(
  'no-top-level-process-env-mutation',
  [
    {
      filename: cli,
      code: 'delete process.env.ORCA_CLI_ELECTRON_EXECUTABLE; delete process.env.ORCA_CLI_APP_ROOT'
    },
    'Object.assign(process.env)',
    'Object.assign(process, { title: "orca" })',
    'Object.defineProperties(process, { title: { value: "orca" } })',
    'const global = fake; delete global.process.env.X',
    "const proc = require('node:process'); { const proc = fake; delete proc.env.X }",
    "const require = mock; const proc = require('process'); delete proc.env.X",
    "const proc = require('process'); const env = { ...proc.env }; delete env.X",
    'const { env } = process; { const env = {}; delete env.X }',
    "const require = mock; delete require('node:process').env.X",
    'const env = { ...process.env }; delete env.X',
    'const env = Object.assign({}, process.env); delete env.X',
    'const env = process.env; { const env = {}; delete env.X }',
    'const { env } = process.env; delete env.X',
    "Reflect.set(process, 'title', 'orca')",
    'const process = { env: {} }; delete process.env.X',
    "import { env } from 'node:process'; { const env = {}; delete env.X }",
    "import { env } from 'node:process'; (({env}) => delete env.X)({env:{}})",
    "import { env } from 'process'; for (const [, env] of Object.entries(children)) delete env.X",
    "import { env } from 'process'; for (const {env} of children) delete env.X",
    "import { env } from 'process'; for (const env = {}; ready;) delete env.X",
    "import { env } from 'process'; try {} catch (env) { delete env.X }",
    'function main() { (() => { delete process.env.X })() }',
    'defer(() => delete process.env.X)',
    '(function* () { delete process.env.X })()',
    'class C { x = delete process.env.X; static run() { delete process.env.Y } }',
    'function withHostProcessBootstrap() {} withHostProcessBootstrap()',
    "import { claimHostMallocTunables } from './other/host-malloc-tunables'; claimHostMallocTunables()",
    "import { withHostProcessBootstrap as enter } from './host-process-bootstrap'; function run() { enter() }",
    "import { withHostProcessBootstrap as enter } from './host-process-bootstrap'; ((enter) => enter())(log)"
  ],
  [
    { filename: cli, code: 'delete process.env.ORCA_PANE_KEY' },
    { filename: cli, code: 'process.env.ORCA_CLI_APP_ROOT = "other"' },
    'const { env } = process; delete env.ORCA_PANE_KEY',
    'const { env: vars } = process; delete vars.ORCA_PANE_KEY',
    "delete require('node:process').env.ORCA_PANE_KEY",
    "delete require('process').env.ORCA_PANE_KEY",
    "const proc = require('node:process'); delete proc.env.ORCA_AGENT_SESSION_ID",
    "const proc = require('process'); proc.env = {}",
    'delete global.process.env.ORCA_TERMINAL_HANDLE',
    'Object.defineProperties(process, { env: { value: {} } })',
    'Object.assign(process, { env: {} })',
    'delete process.env.X',
    'const env = process.env; delete env.ORCA_PANE_KEY',
    'const env = process.env; env.ORCA_AGENT_TEAMS_TEAM_ID = "new"',
    "const env = process.env; Reflect.deleteProperty(env, 'ORCA_TERMINAL_HANDLE')",
    "const env = process.env; Object.defineProperty(env, 'ORCA_AGENT_SESSION_ID', descriptor)",
    'process.env = {}',
    'process.env.X ??= "1"',
    'process.env[key] ||= "2"',
    'globalThis.process["env"].X &&= "3"',
    "import { env as vars } from 'node:process'; delete vars.X",
    "import { env } from 'process'; for (const env of children) {} delete env.X",
    '(() => { delete process.env.X })()',
    '(function () { delete process.env.X })()',
    'class C { static { delete process.env.X } }',
    'class C { public /* memo */ static x = delete process.env.X }',
    'class C { [process.env.X = "1"]() {} }',
    'class C { [delete process.env.X] = 1 }',
    'Object.assign((process.env satisfies object)!, next)',
    "Object.defineProperty(process.env, 'X', descriptor)",
    'Object.defineProperties(process.env, descriptors)',
    "Reflect.deleteProperty(process.env, 'X')",
    "Reflect.set(process.env, 'X', '1')",
    "Reflect.defineProperty(process.env, 'X', descriptor)",
    "Reflect.set(process, 'env', {})",
    "Object.defineProperty(process, 'env', { value: {} })",
    "import { withHostProcessBootstrap as enter } from './host-process-bootstrap'; enter(kind, fn)",
    "import { dropInheritedOrcaIdentityEnv } from './%68ost-process-bootstrap.ts'; dropInheritedOrcaIdentityEnv(host)",
    "import { claimHostMallocTunables as claim } from './host-process-bootstrap'; claim(host)",
    "import * as malloc from './host-process-bootstrap'; malloc.claimHostMallocTunables(host)"
  ]
)
