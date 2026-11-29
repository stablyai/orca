import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applicationHomePath } from '../../shared/app-lifecycle/identity/application-home'
import { getUserKeybindingsPath } from '../keybindings/keybinding-file'
import { getSecretPath as getBitbucketSecretPath } from '../bitbucket/credential-store'
import { getTokenDir as getJiraTokenDir } from '../jira/site-credential-store'
import { getWorkspaceTokenDir as getLinearWorkspaceTokenDir } from '../linear/accounts/linear-credential-paths'
import { getMiniMaxCookiePath } from '../minimax/minimax-cookie-store'
import { getOpenAiKeyPath } from '../speech/openai-api-key-store'
import { getZcodePlanApiKeyPath } from '../zcode/zcode-plan-api-key-store'
import { botToolCredentialsPath } from '../bots/bot-tool-credentials'

describe('application-owned credential isolation', () => {
  it('keeps Kairo credential stores inside the Kairo home, never Kairo home', () => {
    const home = applicationHomePath()

    expect(getUserKeybindingsPath(homedir())).toBe(join(home, 'keybindings.json'))
    expect(getBitbucketSecretPath()).toBe(join(home, 'bitbucket-credential.enc'))
    expect(getJiraTokenDir()).toBe(join(home, 'jira-tokens'))
    expect(getLinearWorkspaceTokenDir()).toBe(join(home, 'linear-tokens'))
    expect(getMiniMaxCookiePath()).toBe(join(home, 'minimax-session-cookie.enc'))
    expect(getOpenAiKeyPath()).toBe(join(home, 'openai-speech-token.enc'))
    expect(getZcodePlanApiKeyPath()).toBe(join(home, 'zcode-plan-api-key.enc'))
    expect(botToolCredentialsPath('/tmp/kairo-bot')).toMatch(
      new RegExp(`^${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/bot-tool-credentials/`)
    )
    expect(home.endsWith('.kairo')).toBe(true)
  })
})
