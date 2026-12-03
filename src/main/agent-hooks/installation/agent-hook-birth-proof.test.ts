import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { isAgentHookConsentProfile } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookFootprint } from './agent-hook-footprint-file'
import { startAgentHookBirthProof } from './agent-hook-birth-proof'
import { readOrcaRootTrace } from './orca-root-trace'

const roots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function prove(input: {
  born?: boolean
  active?: boolean
  rootTrace?: AgentHookFootprint
  footprint?: () => Promise<AgentHookFootprint>
}) {
  const updateSettings = vi.fn()
  const readFootprint = vi.fn(
    () => input.footprint?.() ?? Promise.resolve<AgentHookFootprint>('absent')
  )
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: input.born ?? true, updateSettings },
    '/data',
    {
      active: input.active ?? true,
      rootTrace: input.rootTrace ?? 'absent',
      waitMs: 50,
      readFootprint
    }
  )
  return { proof, updateSettings, readFootprint }
}

it('records a new profile only when it was born on a computer with no Orca trace', async () => {
  const { proof, updateSettings } = prove({})
  await proof
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new' }
  })
})

it.each([
  ['a saved profile', { born: false }],
  ['a build with consent off', { active: false }],
  ['an Orca folder that already has content', { rootTrace: 'present' as const }],
  ['an Orca folder that cannot be read', { rootTrace: 'unknown' as const }]
])('keeps %s on the default route without waiting or reading', (_name, input) => {
  const { proof, updateSettings, readFootprint } = prove(input)
  expect(proof).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()
})

it.each([
  ['an existing hook', () => Promise.resolve<AgentHookFootprint>('present')],
  ['an unreadable agent config', () => Promise.resolve<AgentHookFootprint>('unknown')],
  ['a failed read', () => Promise.reject<AgentHookFootprint>(new Error('worker died'))],
  ['a read that never finishes', () => new Promise<AgentHookFootprint>(() => {})]
])('records nothing after %s', async (_name, footprint) => {
  const { proof, updateSettings } = prove({ footprint })
  await proof
  expect(updateSettings).not.toHaveBeenCalled()
})

it('never asks while consent is off, and never trusts a marker from an install-by-default build', () => {
  expect(isAgentHookConsentProfile({ agentHookAdmission: { version: 2, state: 'new' } })).toBe(
    false
  )
  expect(isAgentHookConsentProfile({ agentHookAdmission: { version: 1, state: 'new' } })).toBe(
    false
  )
})

it('treats any entry in an Orca folder as a trace, and a missing or empty folder as none', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-root-trace-'))
  roots.push(root)
  const empty = join(root, 'empty')
  const used = join(root, 'used')
  mkdirSync(empty)
  mkdirSync(used)
  writeFileSync(join(used, 'orca-data.json'), '{}')
  const file = join(root, 'file')
  writeFileSync(file, '')

  expect(readOrcaRootTrace([join(root, 'missing'), empty], [], true)).toBe('absent')
  expect(readOrcaRootTrace([empty, used], [], true)).toBe('present')
  expect(readOrcaRootTrace([join(file, 'child')], [], true)).toBe('absent')
  // Without listing (Windows), a folder that exists is a trace whatever it holds, so nothing is ever listed.
  expect(readOrcaRootTrace([join(root, 'missing'), join(file, 'child')], [], false)).toBe('absent')
  expect(readOrcaRootTrace([join(root, 'missing'), empty], [], false)).toBe('present')
  // A saved profile is recognized from its own file, without opening any folder.
  expect(readOrcaRootTrace([join(root, 'missing')], [join(used, 'orca-data.json')])).toBe('present')
  expect(readOrcaRootTrace([empty], [join(empty, 'orca-data.json')], true)).toBe('absent')
})

it('still lets hook setup start when saving the new-profile record fails', async () => {
  const proof = startAgentHookBirthProof(
    {
      profileBornThisLoad: true,
      updateSettings: () => {
        throw new Error('disk full')
      }
    },
    '/data',
    {
      active: true,
      rootTrace: 'absent',
      waitMs: 50,
      readFootprint: () => Promise.resolve('absent')
    }
  )
  await expect(proof).resolves.toBeUndefined()
})

it('never starts the check in a server process, which captures no trace of its own', () => {
  // A managed SSH or WSL server and a paired host's server keep installing by default.
  const updateSettings = vi.fn()
  const readFootprint = vi.fn(() => Promise.resolve<AgentHookFootprint>('absent'))
  const proof = startAgentHookBirthProof({ profileBornThisLoad: true, updateSettings }, '/data', {
    active: true,
    readFootprint
  })
  expect(proof).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()
})
