// #78518: the publish gate refuses `orca artifacts share` when publishing is off; the preamble must match.
import { describe, expect, it } from 'vitest'
import { BOT_AGENTS } from '../../shared/bot-types'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import {
  configureSharedCloudServices,
  createSharedOrcaRuntime
} from '../backend/shared-runtime-construction'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import { StatsCollector } from '../stats/collector'
import { botRulesBlock } from './bot-preamble'
import { withTeamSharingOn } from './team-share/team-sharing-switch.test-fixture'

function wireHost(settings: { artifactSharingEnabled?: boolean }) {
  const { runtime } = createSharedOrcaRuntime({
    store: partialRuntimeStore({ getSettings: () => settings }),
    stats: new StatsCollector(),
    agentHookServer: new AgentHookServer()
  })
  configureSharedCloudServices(runtime, {
    userDataPath: '/unused',
    isPackaged: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these fields.
    getSettings: () => settings as never
  })
}

describe('bot preamble Artifact guidance follows the host publish gate', () => {
  it('omits the Artifact link and share command while publishing is off and restores them when on', () => {
    const settings: { artifactSharingEnabled?: boolean } = { artifactSharingEnabled: false }
    wireHost(settings)
    for (const agent of BOT_AGENTS) {
      const off = botRulesBlock(agent)
      expect(off).not.toContain('orca artifacts share')
      expect(off).not.toContain('Artifact link')
      expect(off).toContain('send reports/pages via `--file`')
      expect(off).toContain('never a bare local path or `file://` link')
      expect(off).toContain('NO_REPLY')
    }

    settings.artifactSharingEnabled = true
    for (const agent of BOT_AGENTS) {
      const on = botRulesBlock(agent)
      expect(on).toContain('send reports/pages via Artifact link or `--file`')
      expect(on).toContain('`orca artifacts share` only if asked to publish publicly')
    }

    settings.artifactSharingEnabled = false
    for (const agent of BOT_AGENTS) {
      expect(botRulesBlock(agent)).not.toContain('orca artifacts share')
    }
  })

  it('keeps the team-sharing automation wording when publishing is off', () => {
    wireHost({ artifactSharingEnabled: false })
    const block = botRulesBlock('claude')
    expect(block).toContain('here (your Chat if elsewhere)')
    expect(block).not.toContain('orca artifacts share')
  })

  describe('with team sharing on', () => {
    withTeamSharingOn()

    it('keeps team sharing and automation copy alongside the publish gate', () => {
      const settings: { artifactSharingEnabled?: boolean } = { artifactSharingEnabled: false }
      wireHost(settings)
      expect(botRulesBlock('claude')).toContain("here (requester's Home Chat if elsewhere)")
      expect(botRulesBlock('claude')).not.toContain('orca artifacts share')

      settings.artifactSharingEnabled = true
      const on = botRulesBlock('claude')
      expect(on).toContain("here (requester's Home Chat if elsewhere)")
      expect(on).toContain('`orca artifacts share` only if asked to publish publicly')
    })
  })
})
