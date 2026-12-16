// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { i18n } from '@/i18n/i18n'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from '../../host-access/native-chat-host-setup'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const PI_FAILURE =
  'Sign in to Pi by running `pi` and using `/login` on the computer running this chat.'
const FOREIGN_FAILURE = 'Please log in to your coding tool from its own window.'
const CODEX_FAILURE = "Codex isn't signed in. Run `codex login`."

const signInSetup: NativeChatHostSetup = {
  signIn: {
    signingIn: false,
    signIn: () => {},
    loginCommand: 'opencode2 auth login'
  },
  install: null
}

beforeAll(async () => {
  i18n.addResourceBundle(
    'zh',
    'translation',
    {
      components: {
        'native-chat': {
          signInNotice: { notSignedIn: '{{agent}} 尚未登录' }
        }
      }
    },
    true,
    true
  )
  await i18n.changeLanguage('zh')
})

afterAll(async () => {
  i18n.removeResourceBundle('zh', 'translation')
  await i18n.changeLanguage('en')
})

afterEach(cleanup)

function renderNotice(
  text: string,
  options: {
    agentName?: string
    setup?: NativeChatHostSetup | null
    rowId?: string
  } = {}
): void {
  const { agentName = 'OpenCode 2', setup = signInSetup, rowId = 'failure-row' } = options
  render(
    <TooltipProvider>
      <NativeChatHostSetupContext.Provider value={setup}>
        <NativeChatNoticeRow
          messageId={rowId}
          agentName={agentName}
          block={{
            type: 'text',
            tone: 'error',
            text,
            failure: { kind: 'notSignedIn' }
          }}
        />
      </NativeChatHostSetupContext.Provider>
    </TooltipProvider>
  )
}

function primaryText(container: HTMLElement): string {
  return [...container.querySelectorAll('p')].map((node) => node.textContent).join('\n')
}

describe('historical not-signed-in rows after an agent switch', () => {
  it('keeps the failing agent name from Pi wording under OpenCode 2', () => {
    renderNotice(PI_FAILURE)
    expect(primaryText(document.body)).toContain('Pi 尚未登录')
    expect(primaryText(document.body)).not.toContain('OpenCode 2 尚未登录')
  })

  it('keeps the failing agent name on a resolved historical Pi row', () => {
    renderNotice(PI_FAILURE, {
      setup: { signIn: null, install: null, unresolvedFailureRows: new Set() }
    })
    expect(primaryText(document.body)).toContain('Pi 尚未登录')
    expect(primaryText(document.body)).not.toContain('OpenCode 2 尚未登录')
  })

  it('keeps stored wording when it matches no catalog agent', () => {
    renderNotice(FOREIGN_FAILURE)
    expect(primaryText(document.body)).toContain(FOREIGN_FAILURE)
    expect(primaryText(document.body)).not.toContain('OpenCode 2 尚未登录')
  })

  it('keeps the current-agent failure on the short translated path', () => {
    renderNotice(CODEX_FAILURE, { agentName: 'Codex' })
    expect(primaryText(document.body)).toContain('Codex 尚未登录')
  })
})
