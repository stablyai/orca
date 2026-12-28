import { useCnbInstalled } from '@/lib/work-items/cnb/use-cnb-installed'
import { Button } from '@/components/ui/button'
import { useCnbRead } from '@/lib/work-items/cnb/cnb-task-client'
import { useCnbLabels } from '@/lib/work-items/cnb/cnb-task-labels'
import { CnbConnectorLink } from '@/components/integrations/cnb/CnbConnectorLink'
function CnbRepositorySource({ onBrowse }: { onBrowse: () => void }) {
  const label = useCnbLabels()
  const config = useCnbRead({ mode: 'config' }, 0)
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <strong>
        {label('provider')} · {config.data?.repo || label('repository')}
      </strong>
      {config.data && (!config.data.repo || config.data.hasToken === false) && <CnbConnectorLink />}
      <Button variant="ghost" size="xs" onClick={onBrowse}>
        {label('projectTasks')}
      </Button>
      <span className="text-muted-foreground">{config.error || label('projects')}</span>
    </div>
  )
}
export function CnbProjectSource({ onBrowse }: { onBrowse: () => void }) {
  const installed = useCnbInstalled()
  return installed && window.api.plugins?.cnbNativeTasks ? (
    <CnbRepositorySource onBrowse={onBrowse} />
  ) : null
}
