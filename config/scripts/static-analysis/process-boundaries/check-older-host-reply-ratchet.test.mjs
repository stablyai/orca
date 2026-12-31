import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { findRepliesOlderHostsBreak } from './check-older-host-reply-ratchet.mjs'

let root

const write = (file, lines) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), `${lines.join('\n')}\n`)
}
const writeTab = (fields, kindModule = '../kinds/tab-kind') =>
  write('src/shared/tabs/tab.ts', [
    `import type { TabKind } from '${kindModule}'`,
    'declare const brand: unique symbol',
    `export type Tab = { id: string & { [brand]: true }; kind: TabKind; ${fields} }`
  ])
const writeReplies = (rows) =>
  write('src/shared/rpc-contract/tab-rpc-results.ts', [
    "import type { Tab } from '#shared/tabs/tab'",
    'export type TabRpcResults = {',
    ...rows.map((row) => `  ${row}`),
    '}'
  ])
const git = (...args) => execFileSync('git', args, { cwd: root })
const brokenMethods = () =>
  findRepliesOlderHostsBreak(root.split(path.sep).join('/'), 'HEAD').map(({ method }) => method)

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'older-host-reply-'))
  const imports = { '#shared/*': './src/shared/*.ts' }
  write('package.json', [JSON.stringify({ name: 'app', version: '1.0.0', imports })])
  write('src/shared/rpc-contract/rpc-result-by-method.ts', [
    "export type { TabRpcResults as RpcResultByMethod } from './tab-rpc-results'"
  ])
  write('src/shared/kinds/tab-kind.ts', ["export type TabKind = 'a' | 'b'"])
  writeTab('title: string')
  writeReplies(["'tab.list': { tabs: Tab[] }"])
  git('init', '-q')
  git('add', '.')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base'
  )
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

it('reports a field older hosts do not send', () => {
  writeTab('title: string; pinned: boolean')
  expect(brokenMethods()).toEqual(['tab.list'])
})

it('accepts an optional field, a wider value and a new method', () => {
  writeTab('title: string | null; pinned?: boolean')
  writeReplies(["'tab.list': { tabs: Tab[] }", "'tab.show': { tab: Tab }"])
  expect(brokenMethods()).toEqual([])
})

it('reports a value taken away in a folder that moved', () => {
  rmSync(path.join(root, 'src/shared/kinds'), { recursive: true })
  write('src/shared/tab-kinds/tab-kind.ts', ["export type TabKind = 'a'"])
  writeTab('title: string', '../tab-kinds/tab-kind')
  expect(brokenMethods()).toEqual(['tab.list'])
})
