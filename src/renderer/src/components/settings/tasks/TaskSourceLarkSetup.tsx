import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getConnectStepState, type TaskProviderReadiness } from './task-source-setup-state'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { Input } from '@/components/ui/input'
import { getLarkProfile, type useLarkSession } from '@/components/task-page/lark/use-lark-tasks'
import { larkErrorText } from '@/components/task-page/lark/LarkFeedback'

export function LarkSetupSteps({
  lark,
  readiness,
  description,
  providerLabel,
  canHide,
  onToggleVisible
}: {
  lark: ReturnType<typeof useLarkSession>
  readiness: TaskProviderReadiness
  description: string
  providerLabel: string
  canHide: boolean
  onToggleVisible: () => void
}) {
  const t = useTranslate()
  const [profile, setProfile] = useState(getLarkProfile)
  return (
    <ol className="divide-y divide-border/50">
      <TaskSourceStepRow
        index={1}
        state={getConnectStepState(readiness)}
        title={t('larkTasks.account', 'Local lark-cli account')}
        description={
          lark.result?.ok
            ? lark.result.data.userName || description
            : lark.result
              ? larkErrorText(lark.result.errorCode, t)
              : description
        }
      >
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!lark.saveProfile(profile)) {
              toast.error(
                t('auto.components.TaskPage.609532fae7', 'Failed to save default task source.')
              )
            }
          }}
        >
          <Input
            value={profile}
            maxLength={128}
            density="compact"
            className="min-w-36 flex-1"
            aria-label={t('larkTasks.profile', 'CLI profile (optional)')}
            placeholder={t('larkTasks.defaultProfile', 'Use the active lark-cli profile')}
            onChange={(event) => setProfile(event.target.value)}
          />
          <Button size="sm" type="submit" variant="outline" disabled={readiness.checking}>
            {t('larkTasks.check', 'Apply and check')}
          </Button>
        </form>
      </TaskSourceStepRow>
      <TaskSourceShowInTasksStep
        index={2}
        providerLabel={providerLabel}
        visible={readiness.visible}
        canHide={canHide}
        onToggleVisible={onToggleVisible}
      />
    </ol>
  )
}
