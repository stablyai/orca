import { describe, expect, it } from 'vitest'
import { cloudBotMcpRows, toggledMcpSelection } from './cloud-bot-mcp-rows'
import { PolicyInput } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { BOT_DETAIL } from './cloud-bots-api-fixtures'
import { policyInputFrom } from './cloud-bot-policy-edit'
import { publishDraftOf, publishPolicyInput } from './cloud-bot-publish-policy'

const PROJECT = 'env_0123456789abcdef01'
const server = (
  id: string,
  patch: Partial<{
    owner: 'org' | 'you'
    projectId: string | null
    auth: 'none' | 'headers' | 'oauth'
    signIn: { signedInBy: string; signedInAt: number } | null
  }> = {}
) => ({
  id,
  name: id.slice(-4),
  owner: 'org' as const,
  projectId: null,
  auth: 'none' as const,
  signIn: null,
  ...patch
})

const ID = (n: number) => `mcp_${String(n).padStart(20, '0')}`

describe('cloudBotMcpRows', () => {
  it('lists team servers for the bot’s project as usable, with a reason for each a run would skip', () => {
    const rows = cloudBotMcpRows(
      [
        server(ID(1)),
        server(ID(2), { projectId: PROJECT }),
        server(ID(3), { projectId: 'env_ffffffffffffffffff' }),
        server(ID(4), { auth: 'oauth' }),
        server(ID(5), { owner: 'you' }),
        server(ID(6), { projectId: 'env_ffffffffffffffffff' })
      ],
      [ID(1), ID(3), ID(9)],
      PROJECT
    )
    expect(rows.map((row) => [row.id, row.selected, row.blocked])).toEqual([
      [ID(1), true, null],
      [ID(2), false, null],
      [ID(3), true, 'other-project'],
      [ID(4), false, 'needs-sign-in'],
      [ID(9), true, 'removed'],
      [ID(5), false, 'personal']
    ])
    // Another project's server shows only when selected.
    expect(rows.some((row) => row.id === ID(6))).toBe(false)
  })

  it('turns a usable server on, and a blocked one only off', () => {
    const [usable, blocked] = [
      { id: ID(2), name: 'b', selected: false, blocked: null },
      { id: ID(4), name: 'd', selected: false, blocked: 'needs-sign-in' as const }
    ]
    expect(toggledMcpSelection([ID(1)], usable)).toEqual([ID(1), ID(2)])
    expect(toggledMcpSelection([ID(1)], blocked)).toEqual([ID(1)])
    expect(toggledMcpSelection([ID(1), ID(4)], { ...blocked, selected: true })).toEqual([ID(1)])
  })
})

describe('policyInputFrom and team MCP servers', () => {
  const view = {
    ...BOT_DETAIL.policy,
    environment: { ...BOT_DETAIL.policy.environment, mcpServerIds: [ID(1)] }
  }
  const publish = publishPolicyInput(publishDraftOf(view.publish), view.repo.baseBranch)
  it('leaves them out of an unrelated save (the connector keeps them), and sends the switches’ list', () => {
    expect('mcpServerIds' in policyInputFrom(view, publish).environment).toBe(false)
    const input = policyInputFrom(view, publish, { mcpServerIds: [ID(1), ID(2), ID(2)] })
    expect(input.environment.mcpServerIds).toEqual([ID(1), ID(2)])
    expect(PolicyInput.safeParse(input).success).toBe(true)
    expect(policyInputFrom(view, publish, { mcpServerIds: [] }).environment.mcpServerIds).toEqual(
      []
    )
  })
})
