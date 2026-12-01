import React from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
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
  toast(t('antigravity.usage.toast.enabledTitle', 'Antigravity usage enabled'), {
    description: t(
      'antigravity.usage.toast.enabledDescription',
      'Use at your own risk. Turn off anytime from the usage menu.'
    )
  })
}

export function disableAntigravityUsageMeter(t: Translate): void {
  const state = useAppStore.getState()
  void state.updateSettings({ antigravityUsageEnabled: false })
  toast(t('antigravity.usage.toast.disabledTitle', 'Antigravity usage turned off'), {
    description: t(
      'antigravity.usage.toast.disabledDescription',
      'Everything else in Orca is unaffected.'
    )
  })
}

/** Confirmation gate before enabling Antigravity usage checks. */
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="confirm" surface="security" initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {t('antigravity.usage.disclaimer.title', 'Show Antigravity usage?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'antigravity.usage.disclaimer.body',
              "Checking Antigravity usage from outside apps isn't officially supported, so this is off by default. If you turn it on, use it at your own risk."
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="text-[13px] leading-normal text-muted-foreground">
          {t(
            'antigravity.usage.disclaimer.reassure',
            'Everything else in Orca works normally without it.'
          )}
        </p>

        <DialogFooter>
          <DialogCancel>{t('antigravity.usage.disclaimer.cancel', 'Cancel')}</DialogCancel>
          <Button
            size="sm"
            onClick={() => {
              onOpenChange(false)
              onConfirm()
            }}
          >
            {t('antigravity.usage.disclaimer.confirm', 'Turn on')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
