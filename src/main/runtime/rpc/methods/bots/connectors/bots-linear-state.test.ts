import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import { BOT_LINEAR_METHODS } from './bots-linear'

vi.mock('../../../../../linear/accounts/linear-sign-in', () => ({
  readLinearSignIn: async () => null
}))

const acme = { workspaceId: 'org-1', name: 'Acme', urlKey: 'acme', installed: true }
const value = {
  installUrl: 'https://connector.example/linear/install',
  workspaces: [{ ...acme, userId: 'u1', userName: 'Ada', defaultBotId: null }]
}

// The runtime's real part, so its methods need the object they belong to.
function contextFor(features: readonly string[]): RpcContext {
  const bots = Object.create(RuntimeBotsPart.prototype, {
    connectorCloud: {
      value: {
        current: () => ({
          call: async () => ({ ok: true, value }),
          cloudFeatures: () => new Set(features)
        })
      }
    },
    records: {
      value: {
        assertEnabled: () => {},
        list: () =>
          ['own', 'shared'].map((id) => ({
            id,
            linearWorkspaces: [{ workspaceId: 'org-1', workspaceName: 'Acme' }]
          })),
        shareRoles: { onTeam: (id: string) => id === 'shared' }
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the state read uses only the bots part.
  return { runtime: { parts: { bots } } } as unknown as RpcContext
}

const read = (features: readonly string[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the state read takes no params.
  BOT_LINEAR_METHODS[0].handler(null as never, contextFor(features))

it('answers the linked workspaces as the cloud sent them while the account is not on', async () => {
  expect(await read([])).toEqual({ ok: true, value })
})

it('says whose name each bot works under once the account is on', async () => {
  expect(await read(['bots.ownName'])).toMatchObject({
    ok: true,
    value: {
      worksAs: [
        { botId: 'own', as: { kind: 'bot', canSignIn: true } },
        { botId: 'shared', as: { kind: 'bot', canSignIn: false } }
      ]
    }
  })
})
