import React, { type Dispatch, type SetStateAction } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { UnifiedSessionRow } from '../workspace-attribution/resource-usage-merge-types'

export function renderResourceUsageKillDialog(
  {
    killConfirm,
    setKillConfirm,
    killing,
    runKillConfirmed
  }: {
    killConfirm: UnifiedSessionRow | null
    setKillConfirm: Dispatch<SetStateAction<UnifiedSessionRow | null>>
    killing: boolean
    runKillConfirmed: () => Promise<void>
  },
  t: Translate = translate
): React.JSX.Element {
  return (
    <Dialog
      open={killConfirm !== null}
      onOpenChange={(next) => {
        if (next) {
          return
        }
        if (killing) {
          return
        }
        setKillConfirm(null)
      }}
    >
      <DialogContent
        className="z-[80] max-w-md"
        overlayClassName="z-[80]"
        showCloseButton={!killing}
        onPointerDownOutside={(e) => {
          if (killing) {
            e.preventDefault()
          }
        }}
        onEscapeKeyDown={(e) => {
          if (killing) {
            e.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t(
              'auto.components.status.bar.ResourceUsageStatusSegment.e9a5d3c2b1f0',
              'Kill {{value0}}?',
              {
                value0:
                  killConfirm?.label ??
                  t(
                    'auto.components.status.bar.ResourceUsageStatusSegment.138b99bd80',
                    'this session'
                  )
              }
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {killConfirm?.teammateName
              ? t(
                  'resourceManager.killTeammateTerminal',
                  "Force-quits {{name}}'s terminal. Any unsaved work in the pane is lost. This can't be undone.",
                  { name: killConfirm.teammateName }
                )
              : t(
                  'auto.components.status.bar.ResourceUsageStatusSegment.67c4ecda49',
                  "Force-quits this terminal. Any unsaved work in the pane is lost. This can't be undone."
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setKillConfirm(null)} disabled={killing}>
            {t('auto.components.status.bar.ResourceUsageStatusSegment.946d9f94d0', 'Cancel')}
          </Button>
          <Button variant="destructive" onClick={() => void runKillConfirmed()} disabled={killing}>
            {killing ? <LoaderCircle className="size-4 animate-spin" /> : null}
            {killing
              ? t('auto.components.status.bar.ResourceUsageStatusSegment.41ae4fa725', 'Killing…')
              : t(
                  'auto.components.status.bar.ResourceUsageStatusSegment.b10695d6ce',
                  'Kill session'
                )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
