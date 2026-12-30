// @protected-copy: drawn inside the security-surface setup dialog
// Slack may hold an app Orca has no secrets for: the person looks before another one is made.
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogFooter } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

export function SlackUncertainStep({
  botName,
  onAgain
}: {
  botName: string
  onAgain: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  const [checkedSlack, setCheckedSlack] = useState(false)
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {t(
          'bots.slack.setup.uncertain',
          'Slack may have created an app named {{name}} that Orca cannot use. Delete it in Slack app settings if it is there, then set up again.',
          { name: botName }
        )}
      </p>
      <div className="flex items-center gap-2">
        <Checkbox
          id={checkboxId}
          checked={checkedSlack}
          onCheckedChange={(checked) => setCheckedSlack(checked === true)}
        />
        <Label htmlFor={checkboxId}>
          {t(
            'bots.slack.setup.uncertainChecked',
            'I checked Slack: there is no such app, or I deleted it'
          )}
        </Label>
      </div>
      <DialogFooter>
        <Button disabled={!checkedSlack} onClick={onAgain}>
          {t('bots.slack.setup.again', 'Set up again')}
        </Button>
      </DialogFooter>
    </div>
  )
}
