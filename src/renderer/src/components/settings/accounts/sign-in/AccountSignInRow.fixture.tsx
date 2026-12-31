import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ClaudePastedCodeForm } from '../claude/ClaudePastedCodeForm'
import { AccountSignInRow } from './AccountSignInRow'

const BROWSER_LINK =
  'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A46077%2Fcallback&state=demo'
const CODE_LINK = 'https://claude.ai/oauth/authorize?z-demo-code-challenge'

function ClaudeSignInRowPreview({ initialCodeForm = false }: { initialCodeForm?: boolean }) {
  const t = useTranslate()
  const [showCodeForm, setShowCodeForm] = useState(initialCodeForm)
  const [verifying, setVerifying] = useState(false)
  return (
    <div className="settings-view-shell bg-background p-4 text-foreground">
      <AccountSignInRow
        title={t('accounts.directory.signInClaude', 'Sign in with Claude')}
        url={BROWSER_LINK}
        copyUrl={CODE_LINK}
        verifying={verifying}
        onCancel={() => {
          setShowCodeForm(false)
          setVerifying(false)
        }}
        onLinkCopied={() => setShowCodeForm(true)}
        codeStepTitle={t('accounts.directory.claudeCode', 'Enter the code from Claude')}
        codeForm={
          showCodeForm ? (
            <ClaudePastedCodeForm
              verifying={verifying}
              onSubmitting={() => setVerifying(true)}
              onSubmitFailed={() => setVerifying(false)}
              onCancel={() => {
                setShowCodeForm(false)
                setVerifying(false)
              }}
            />
          ) : undefined
        }
      />
    </div>
  )
}

export const claudeBrowserFastPath = defineFixture({
  width: 560,
  render: () => <ClaudeSignInRowPreview />
})

export const claudePastedCode = defineFixture({
  width: 560,
  render: () => <ClaudeSignInRowPreview initialCodeForm />
})

export const claudePastedCodeNarrow = defineFixture({
  width: 360,
  render: () => <ClaudeSignInRowPreview initialCodeForm />
})

export const claudeIncompleteCode = defineFixture({
  width: 560,
  render: () => <ClaudeSignInRowPreview initialCodeForm />,
  interact: (frame) => {
    const input = frame.querySelector('input')
    if (!input) {
      return
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'half-of-the-code'
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
    requestAnimationFrame(() => input.form?.requestSubmit())
  }
})
