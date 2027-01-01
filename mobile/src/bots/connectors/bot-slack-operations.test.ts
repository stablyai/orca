import { describe, expect, it } from 'vitest'
import {
  botShareGitHubState,
  botShareLinearState
} from '../../../../src/main/bots/team-share/bot-share-connector-views'
import { gitHubStateRead, linearStateRead } from './bot-connector-people-operations'
import { slackSetPostAs, slackSetUpApp } from './bot-slack-operations'

const rpcReply = (result: unknown) => ({ id: 'rpc-1', ok: true as const, result })

describe('mobile Slack host refusal parsing', () => {
  it('caps slack_refused detail at 500 characters and redacts Slack tokens and control chars', () => {
    const longRefusal = slackSetUpApp.interpret(
      rpcReply({ ok: false, error: 'slack_refused', detail: 'x'.repeat(600) })
    )
    expect(longRefusal).toStrictEqual({
      ok: false,
      error: 'slack_refused',
      detail: 'x'.repeat(500)
    })

    const redacted = slackSetPostAs.interpret(
      rpcReply({
        ok: false,
        error: 'slack_refused',
        detail:
          'bad\u202e\n xoxe.xoxp-1-AbC123-def and xoxb-1-abc_def_ghi and xapp-1-A0-xyz and xwfp-1-Ab_c-9 '
      })
    )
    expect(redacted).toStrictEqual({
      ok: false,
      error: 'slack_refused',
      detail: 'bad [token] and [token] and [token] and [token]'
    })
  })
})

it('reads the GitHub and Linear state a host gives a teammate, with no install address', () => {
  const account = { userId: '1', login: 'maya' }
  const installUrl = 'https://example.com/install'
  const github = botShareGitHubState(
    {
      installUrl,
      account,
      accounts: [{ ...account, installations: ['7'], defaultBotId: null }],
      installations: [{ installationId: '7', accountLogin: 'acme', repositories: null }],
      defaultBotId: null
    },
    { id: 'bot-shared', github: {} }
  )
  const workspace = {
    workspaceId: 'L1',
    name: 'Acme',
    urlKey: 'acme',
    installed: true,
    userId: 'u1',
    userName: 'Maya',
    defaultBotId: null
  }
  const linear = botShareLinearState(
    { installUrl, workspaces: [workspace] },
    {
      id: 'bot-shared',
      linear: null,
      linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Acme' }]
    }
  )
  expect(gitHubStateRead.interpret(rpcReply({ ok: true, value: github }))).toMatchObject({
    value: { installUrl: '', installations: [{ installationId: '7', accountLogin: 'acme' }] }
  })
  expect(linearStateRead.interpret(rpcReply({ ok: true, value: linear }))).toMatchObject({
    value: { installUrl: '', workspaces: [{ workspaceId: 'L1' }] }
  })
})
