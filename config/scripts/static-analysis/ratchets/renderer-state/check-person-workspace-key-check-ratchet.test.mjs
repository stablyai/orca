import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { countPersonWorkspaceKeyChecks, main } from './check-person-workspace-key-check-ratchet.mjs'

const roots = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'person-key-ratchet-'))
  roots.push(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  write(root, files)
  return root
}

function write(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
  execFileSync('git', ['add', '-A'], { cwd: root })
}

it('counts each check, called or handed along, and nothing an import, comment or string names', () => {
  expect(
    countPersonWorkspaceKeyChecks(
      [
        "import { isPersonWorkspaceKey, parsePersonWorkspaceKey, homeOfPersonWorkspace, teammateViewKeyOf } from './person-workspace-key'",
        'if (isPersonWorkspaceKey(id)) {}',
        'ids.filter(isPersonWorkspaceKey)',
        'parsePersonWorkspaceKey(id)',
        'homeOfPersonWorkspace(id)',
        'const view = teammateViewKeyOf(environmentId)',
        'isTeammateViewOwner(owner)',
        'isTeammateViewEnvironment(env)',
        'answersAsTeammateDevice(target)',
        '// isPersonWorkspaceKey(id)',
        "// 'person:'",
        "const label = 'isPersonWorkspaceKey('"
      ].join('\n')
    )
  ).toBe(8)
})

it('does not drop export function bodies before a semicolon-less re-export', () => {
  expect(
    countPersonWorkspaceKeyChecks(
      [
        "import { isPersonWorkspaceKey } from './person-workspace-key'",
        'export function guard(id: string) {',
        '  return isPersonWorkspaceKey(id)',
        '}',
        "export { other } from './other'"
      ].join('\n')
    )
  ).toBe(1)
})

it('catches aliased imports, re-export aliases, and raw prefix literals', () => {
  expect(
    countPersonWorkspaceKeyChecks(
      [
        "import { parsePersonWorkspaceKey as parseK } from './person-workspace-key'",
        'if (parseK(id)) {}',
        "export { isPersonWorkspaceKey as sneakCheck } from './person-workspace-key'",
        "export * from './teammate-view-environment'",
        "export type { PersonWorkspaceKey } from './person-workspace-key'",
        "if (id.startsWith('person:')) {}",
        'if (env.startsWith(`teammate-view:`)) {}'
      ].join('\n')
    )
  ).toBe(5)
})

it('fails when a renderer file not in the baseline checks for a person workspace', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const root = repo({
    'config/person-workspace-key-check-baseline.txt':
      '1 src/renderer/src/owner.ts # entering a view\n',
    'src/renderer/src/owner.ts': 'isPersonWorkspaceKey(id)\n',
    'src/renderer/src/owner.test.ts': 'isPersonWorkspaceKey(id)\n'
  })
  expect(main(root)).toBe(0)

  write(root, {
    'src/renderer/src/terminal-close.ts': 'if (isPersonWorkspaceKey(worktreeId)) {}\n'
  })
  expect(main(root)).toBe(1)
})

it('fails when a row gives no reason', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const root = repo({
    'config/person-workspace-key-check-baseline.txt': '1 src/renderer/src/owner.ts\n',
    'src/renderer/src/owner.ts': 'isPersonWorkspaceKey(id)\n'
  })
  expect(main(root)).toBe(1)
})
