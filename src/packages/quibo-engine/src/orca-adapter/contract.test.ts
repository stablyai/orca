import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ORCA_RPC_METHODS,
  OrgProfileRegistry,
  createInMemoryOrcaTransport,
  createOrcaAdapter,
  type OrcaCaller
} from './index'

function collectRpcMethodNames(rootDir: string): Set<string> {
  const names = new Set<string>()
  const pattern = /name:\s*'([^']+)'/g

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
        const text = readFileSync(full, 'utf8')
        let match: RegExpExecArray | null = pattern.exec(text)
        while (match) {
          names.add(match[1])
          match = pattern.exec(text)
        }
        pattern.lastIndex = 0
      }
    }
  }

  walk(rootDir)
  return names
}

describe('orca-adapter upstream RPC contract', () => {
  it('references only RPC method names that exist in Orca runtime/rpc/methods', () => {
    const methodsRoot = resolve(__dirname, '../../../../main/runtime/rpc/methods')
    const upstreamMethods = collectRpcMethodNames(methodsRoot)

    for (const [key, methodName] of Object.entries(ORCA_RPC_METHODS)) {
      expect(
        upstreamMethods.has(methodName),
        `Expected ORCA_RPC_METHODS.${key} ("${methodName}") to exist in ${methodsRoot}`
      ).toBe(true)
    }
  })

  it('forwards exact method names and profile IDs for bots, automations, worktrees and gates', async () => {
    const registry = new OrgProfileRegistry([
      { orgId: 'lh', profileId: 'lh-prod', endpoint: 'ws://100.110.82.11:7751', maxWorkers: 5 }
    ])
    const { transport, state } = createInMemoryOrcaTransport()
    const adapter = createOrcaAdapter({ registry, transport })

    const omar: OrcaCaller = {
      memberId: 'omar',
      orgId: 'lh',
      role: 'owner',
      source: 'app'
    }

    await adapter.createBot(omar, 'lh', { id: 'lh-lead', name: 'LH Lead Bot', soul: 'Lead LH' })
    await adapter.sendToBot(omar, 'lh', { botId: 'lh-lead', text: 'Check ET-3541' })
    await adapter.createAutomation(omar, 'lh', {
      id: 'notion-watch',
      name: 'Notion watcher',
      schedule: '*/30 * * * * *'
    })
    await adapter.runAutomationNow(omar, 'lh', 'notion-watch')
    await adapter.createWorktree(omar, 'lh', {
      repoPath: '/repos/lh-ai',
      branch: 'et-3541',
      ticketKey: 'ET-3541'
    })
    await adapter.launchAgent(omar, 'lh', {
      worktreePath: '/wt/et-3541',
      prompt: 'Run C19/C20'
    })
    await adapter.resolveHumanGate(omar, 'lh', {
      gateId: 'gate-1',
      kind: 'merge',
      decision: 'approve',
      signedApprovalId: 'sig-omar-001'
    })

    expect(state.calls.map((c) => [c.profileId, c.method])).toEqual([
      ['lh-prod', 'bots.groups.create'],
      ['lh-prod', 'bots.groups.send'],
      ['lh-prod', 'automation.create'],
      ['lh-prod', 'automation.runNow'],
      ['lh-prod', 'worktree.create'],
      ['lh-prod', 'agent.launch'],
      ['lh-prod', 'orchestration.gateResolve']
    ])
  })
})
