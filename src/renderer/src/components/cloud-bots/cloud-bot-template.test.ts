import { describe, expect, it } from 'vitest'
import { GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { BotPackageV1Schema } from '../../../../shared/bots/bot-package'
import { cloudBotTemplate, cloudBotTemplateFile } from './cloud-bot-template'

const bot = GetBotResponse.parse({
  bot: {
    botId: 'cb_0123456789abcdef01234567',
    name: 'Payments bot',
    state: 'enabled',
    activePolicyRev: 3,
    createdByUserId: 'user_owner',
    createdAt: 1,
    updatedAt: 2
  },
  policy: {
    rev: 3,
    instructions: '# Fix flaky tests\nKeep the retry budget under 5 s.',
    repo: {
      githubRepoId: 4242,
      fullName: 'acme/secret-repo',
      installationId: 7777,
      baseBranch: 'release-train'
    },
    environment: { environmentId: 'env_private_1', buildId: 'build_9', machineSize: 'large' },
    harness: { agent: 'claude', model: 'claude-opus-5-5' },
    payer: { kind: 'bot_secret', secretName: 'TEAM_ANTHROPIC_KEY' },
    secretNames: ['TEAM_ANTHROPIC_KEY'],
    egress: { preset: 'bot-default', extraHosts: ['internal.acme.dev'] },
    budgets: {
      runMaxComputeMin: 60,
      runMaxModelUsd: 40,
      maxConcurrentWorkers: 4,
      maxTasksPerRun: 8
    },
    checkCommand: 'pnpm test',
    publish: {
      mode: 'auto',
      prState: 'draft',
      merge: {
        standing: 'when_ready',
        bases: ['release-train'],
        method: 'rebase',
        allowChatIntents: false
      },
      requireDifferentApprover: false,
      workRefPrefix: 'orca-bot-wip/',
      publishedRefPrefix: 'orca/bot/'
    },
    results: { publicThread: 'status_and_link' },
    createdByUserId: 'user_owner',
    createdAt: 1
  },
  grants: [
    {
      grantId: 'cbg_0123456789abcdef01234567',
      principal: { kind: 'user', ref: 'user_grantee' },
      capability: 'approve',
      grantedByUserId: 'user_owner',
      createdAt: 1,
      name: 'Grantee Name'
    }
  ],
  grantsEtag: 'etag_1',
  routes: [
    {
      routeId: 'cbo_0123456789abcdef01234567',
      source: 'slack',
      scope: {
        source: 'slack',
        teamId: 'T_PRIVATE',
        appId: 'A_PRIVATE',
        channelIds: ['C_PRIVATE']
      },
      eventPolicy: { mention: 'react' },
      conversationMode: 'thread',
      state: 'enabled',
      createdAt: 1,
      updatedAt: 1
    }
  ],
  agentLogin: {
    holder: {
      userId: 'user_holder_secret',
      name: 'Holder Person',
      agent: 'claude',
      state: 'active',
      consentedAt: 1,
      consentRev: 1,
      designatedByUserId: 'user_owner',
      stateAt: 1
    },
    invitation: null
  },
  effective: {
    botRunsOn: 'orca_cloud',
    workersRunOn: 'orca_cloud',
    reach: [{ source: 'slack', label: '#private-channel' }]
  },
  me: { capabilities: ['configure'] }
})

describe('cloudBotTemplateFile', () => {
  it('carries what the bot does and leaves out secrets, routes, grants, the repo and its setup', () => {
    const file = cloudBotTemplateFile(cloudBotTemplate(bot))
    // Older builds read it as a plain bot package and drop `cloudTemplate`.
    expect(BotPackageV1Schema.parse(file).name).toBe('Payments bot')
    expect(file.purpose).toBe('Fix flaky tests')
    expect(file.cloudTemplate).toEqual({
      v: 1,
      instructions: '# Fix flaky tests\nKeep the retry budget under 5 s.',
      harness: { agent: 'claude', model: 'claude-opus-5-5' },
      budgets: { runMaxComputeMin: 60, maxConcurrentWorkers: 4, maxTasksPerRun: 8 },
      publish: {
        approval: false,
        draft: true,
        merge: false,
        mergeMethod: 'rebase',
        chatMerges: false,
        requireDifferentApprover: false
      },
      checkCommand: 'pnpm test'
    })
    const text = JSON.stringify(file)
    for (const leak of [
      'TEAM_ANTHROPIC_KEY',
      'T_PRIVATE',
      'A_PRIVATE',
      'C_PRIVATE',
      '#private-channel',
      'user_grantee',
      'Grantee Name',
      'acme/secret-repo',
      '7777',
      'release-train',
      'env_private_1',
      'build_9',
      'internal.acme.dev',
      'cb_0123456789abcdef01234567',
      'user_holder_secret',
      'Holder Person',
      'user_owner'
    ]) {
      expect(text).not.toContain(leak)
    }
  })
})
