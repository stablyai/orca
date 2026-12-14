import { useEffect } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { useConfirmationDialog } from '../../dismiss/confirmation/confirmation-dialog-context'
import { externalAppPrompt } from './browser-external-app-prompt'

function AskOnMount({ appName, terminalLink }: { appName: string; terminalLink?: string }): null {
  const confirm = useConfirmationDialog()
  useEffect(() => {
    const request = terminalLink
      ? { appName, scheme: 'slack', origin: null, rememberSite: null, terminalLink }
      : {
          appName,
          scheme: 'vscode',
          origin: 'https://github.com',
          rememberSite: 'https://github.com'
        }
    void externalAppPrompt.ask(confirm, request, new AbortController().signal)
  }, [appName, confirm, terminalLink])
  return null
}

function promptFixture(appName: string, terminalLink?: string) {
  return defineFixture({
    width: 640,
    render: () => (
      <div className="h-[280px] bg-background">
        <ConfirmationDialogProvider>
          <AskOnMount appName={appName} terminalLink={terminalLink} />
        </ConfirmationDialogProvider>
      </div>
    )
  })
}

export const shortName = promptFixture('Visual Studio Code')

// The verb button must wrap inside the footer instead of clipping or truncating.
export const longUnbrokenName = promptFixture(
  'VisualStudioCodeInsidersDeveloperPreviewEnterpriseEdition'
)

// A terminal hyperlink shows its whole target and offers no "Always allow".
export const terminalLink = promptFixture(
  'Slack',
  'slack://channel?team=T0123456789&id=C0123456789'
)
