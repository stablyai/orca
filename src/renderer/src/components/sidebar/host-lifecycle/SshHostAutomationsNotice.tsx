import { useEffect, useState } from 'react'
import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { readAutomationCountOnSshHosts } from './ssh-host-automations'

export function AutomationsStopLine({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p role="status" className="flex items-start gap-2 text-xs text-muted-foreground">
      <Info className="mt-0.5 size-3 shrink-0" />
      {t(
        'auto.components.sidebar.HostRemoveDialog.automationsStop',
        '{{count}} automations will stop running.',
        { count, defaultValue_one: '{{count}} automation will stop running.' }
      )}
    </p>
  )
}

/** Never gates removal: until the count arrives, or if it can't be read, nothing shows. */
export function SshHostAutomationsNotice({
  targetIds
}: {
  targetIds: readonly string[]
}): React.JSX.Element | null {
  const [count, setCount] = useState(0)
  const targetKey = JSON.stringify(targetIds)
  useEffect(() => {
    let current = true
    void readAutomationCountOnSshHosts(JSON.parse(targetKey)).then(
      (next) => current && setCount(next),
      () => current && setCount(0)
    )
    return () => {
      current = false
    }
  }, [targetKey])

  return count === 0 ? null : <AutomationsStopLine count={count} />
}
