import React, { useId, useState } from 'react'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'

export function enableAntigravityUsageMeter(t: Translate): void {
  const state = useAppStore.getState()
  state.recordFeatureInteraction('usage-tracking')
  void state.updateSettings({ antigravityUsageEnabled: true })
  // Make the meter visible in the status bar right away once opted in.
  if (!state.statusBarItems.includes('antigravity')) {
    state.toggleStatusBarItem('antigravity')
  }
  toast(t('antigravity.usage.toast.enabledTitle', 'Antigravity usage meter enabled'), {
    description: t(
      'antigravity.usage.toast.enabledDescription',
      'Running at your own risk. Turn it off anytime from the usage menu or Settings.'
    )
  })
}

export function disableAntigravityUsageMeter(t: Translate): void {
  const state = useAppStore.getState()
  void state.updateSettings({ antigravityUsageEnabled: false })
  toast(t('antigravity.usage.toast.disabledTitle', 'Antigravity usage meter turned off'), {
    description: t(
      'antigravity.usage.toast.disabledDescription',
      'Background checks stopped. Chats, terminals, and out-of-quota alerts are unaffected.'
    )
  })
}

/** Confirmation gate before enabling background `agy -p /usage` polling. */
export function AntigravityUsageDisclaimerDialog({
  open,
  onOpenChange,
  onConfirm
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  const [accepted, setAccepted] = useState(false)

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setAccepted(false)
    }
    onOpenChange(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        size="confirm"
        surface="security"
        initialFocus="cancel"
        className="sm:max-w-[452px]"
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
              <AgentIcon agent="antigravity" size={13} />
            </span>
            <DialogTitle>
              {t('antigravity.usage.disclaimer.title', 'Enable Antigravity usage meter?')}
            </DialogTitle>
          </div>
          <DialogDescription>
            {t(
              'antigravity.usage.disclaimer.subtitle',
              'This warning is only for the usage meter.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-start gap-2.5 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2.5 text-[12.5px] leading-relaxed">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-status-warning-text"
          />
          <div className="min-w-0 space-y-0.5">
            <p className="font-semibold text-status-warning-text">
              {t('antigravity.usage.disclaimer.riskHeading', 'Why you have to opt in')}
            </p>
            <p className="text-foreground/85">
              {t(
                'antigravity.usage.disclaimer.riskBody',
                'The Antigravity team has asked outside tools not to check usage. If you turn this on, Orca checks your remaining quota in the background for you. Some people have reported account flags from checking usage this way, so use it at your own risk.'
              )}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-[12.5px] leading-relaxed">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-success" />
          <div className="min-w-0 space-y-0.5">
            <p className="font-semibold text-foreground">
              {t(
                'antigravity.usage.disclaimer.reassureHeading',
                'What you keep if you leave this off'
              )}
            </p>
            <p className="text-foreground/85">
              {t(
                'antigravity.usage.disclaimer.reassureBody',
                'Chats, terminal sessions, account switching, and out-of-quota alerts all continue to work normally without background usage checks.'
              )}
            </p>
          </div>
        </div>

        <label
          htmlFor={checkboxId}
          className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2.5 text-[12.5px] leading-snug select-none hover:bg-muted/40"
        >
          <Checkbox
            id={checkboxId}
            checked={accepted}
            onCheckedChange={(checked) => setAccepted(checked === true)}
            className="mt-0.5"
          />
          <span className="text-foreground">
            {t(
              'antigravity.usage.disclaimer.checkbox',
              "I understand this goes against the Antigravity team's guidance and accept the risk."
            )}
          </span>
        </label>

        <DialogFooter>
          <DialogCancel>{t('antigravity.usage.disclaimer.keepOff', 'Keep off')}</DialogCancel>
          <Button
            size="sm"
            disabled={!accepted}
            onClick={() => {
              setAccepted(false)
              onOpenChange(false)
              onConfirm()
            }}
          >
            {t('antigravity.usage.disclaimer.confirm', 'Enable at my own risk')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
