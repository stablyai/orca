// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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

  it('does not show the current sign-in action on a historical row', () => {
    const signIn = vi.fn()
    renderNotice(PI_FAILURE, {
      setup: { signIn: { signingIn: false, signIn }, install: null }
    })
    expect(primaryText(document.body)).toContain('Pi 尚未登录')
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
    expect(signIn).not.toHaveBeenCalled()
  })

  it('does not let current signed-in state rewrite a historical or foreign row', () => {
    renderNotice(PI_FAILURE, {
      setup: { signIn: { signingIn: false, signedIn: true, signIn: vi.fn() }, install: null }
    })
    expect(primaryText(document.body)).toContain('Pi 尚未登录')
    expect(primaryText(document.body)).not.toContain('Signed in. Send again.')
    cleanup()
    renderNotice(FOREIGN_FAILURE, {
      setup: { signIn: { signingIn: false, signedIn: true, signIn: vi.fn() }, install: null }
    })
    expect(primaryText(document.body)).toContain(FOREIGN_FAILURE)
    expect(primaryText(document.body)).not.toContain('Signed in. Send again.')
  })

  it('does not project current managed-account or switch wording onto historical rows', () => {
    renderNotice(PI_FAILURE, {
      setup: {
        signIn: { signingIn: false, signIn: vi.fn(), loginCommand: 'opencode2 auth login' },
        install: null,
        signInAccountLabel: 'Work codex',
        switchedToSignInAccount: true,
        hostLabel: 'Build host'
      }
    })
    expect(primaryText(document.body)).toContain('Pi 尚未登录')
    expect(primaryText(document.body)).not.toContain('Work codex')
    expect(primaryText(document.body)).not.toContain('Orca switched')
    expect(primaryText(document.body)).not.toContain('Build host')
  })

  it('keeps current-agent sign-in action, signed-in state, and account wording', () => {
    const signIn = vi.fn()
    renderNotice(CODEX_FAILURE, {
      agentName: 'Codex',
      setup: { signIn: { signingIn: false, signIn }, install: null }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(signIn).toHaveBeenCalledTimes(1)
    cleanup()
    renderNotice(CODEX_FAILURE, {
      agentName: 'Codex',
      setup: {
        signIn: { signingIn: false, signedIn: true, signIn },
        install: null
      }
    })
    expect(primaryText(document.body)).toContain('Signed in. Send again.')
    cleanup()
    renderNotice(CODEX_FAILURE, {
      agentName: 'Codex',
      setup: {
        signIn: { signingIn: false, signIn },
        install: null,
        signInAccountLabel: 'Work codex',
        switchedToSignInAccount: true
      }
    })
    expect(primaryText(document.body)).toContain('Work codex')
  })
})
