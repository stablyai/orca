// Add apps to <bot>: every app the bot can be given, in one wide dialog filtered by chips. Each app is
// listed once under its direct route; Composio's apps have a section of their own. Add opens the app's
// setup: Orca's own connector dialogs, the Composio account and sign-in, Webhooks, or an app by URL.
import React from 'react'
import { DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { BotAppsCatalog, type BotAppsStep } from '../apps/BotAppsCatalog'
import type { Bot } from '../../../../../shared/bot-types'
import { GoogleAccountsStep, useGoogleSignedInFor } from '../google/GoogleAccountsChoice'
import type { ConnectorSetupOptions } from './ConnectorSetupDialogs'
import { type BotConnectorId, manageConnectors } from './bot-connector-descriptions'

export {
  connectorDescription,
  manageConnectors,
  type BotConnectorId
} from './bot-connector-descriptions'

export function AddConnectorDialogBody({
  step,
  setStep,
  googleStep,
  setGoogleStep,
  bot,
  open,
  onOpenChange,
  onAdd
}: {
  step: BotAppsStep | null
  setStep: (step: BotAppsStep | null) => void
  googleStep: boolean
  setGoogleStep: (value: boolean) => void
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdd: (connector: BotConnectorId, options?: ConnectorSetupOptions) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Google signed in on the bot's host: its Add continues here, on which accounts the bot may use.
  const googleSignedIn = useGoogleSignedInFor(bot, open)
  const title = t('bots.apps.addAppsTitle', 'Add apps to {{bot}}', { bot: bot.name })
  return (
    <>
      {step !== null || googleStep ? <DialogTitle className="sr-only">{title}</DialogTitle> : null}
      {open && googleStep ? (
        <GoogleAccountsStep
          bot={bot}
          onBack={() => setGoogleStep(false)}
          onClose={() => {
            onOpenChange(false)
            setGoogleStep(false)
          }}
        />
      ) : open ? (
        <BotAppsCatalog
          bot={bot}
          title={title}
          onOpenChange={(next) => {
            onOpenChange(next)
            if (!next) {
              setStep(null)
            }
          }}
          onManage={() => {
            onOpenChange(false)
            setStep(null)
            manageConnectors(bot)
          }}
          onAdd={(connector, options) =>
            connector === 'google' && googleSignedIn
              ? setGoogleStep(true)
              : onAdd(connector, options)
          }
          step={step}
          setStep={setStep}
        />
      ) : null}
    </>
  )
}
