import { Download, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { SkillDeleteResult } from '../../../../../shared/skills/deletion/skill-delete-contract'
import { AgentSkillRemoveButton, AgentSkillRemoveStatus } from './AgentSkillRemoveControls'

const partialResult: SkillDeleteResult = {
  operationId: 'fixture-remove-1',
  skills: [
    {
      id: 'orca-computer-use',
      name: 'orca-computer-use',
      status: 'partial',
      removedPaths: ['/Users/sam/.claude/skills/orca-computer-use'],
      stagedPaths: ['/Users/sam/.agents/skills/.orca-computer-use.orca-del-1']
    }
  ]
}

const blockedResult: SkillDeleteResult = {
  operationId: 'fixture-remove-2',
  skills: [
    {
      id: 'orca-cli',
      name: 'orca-cli',
      status: 'skipped',
      blocked: 'unowned',
      removedPaths: []
    }
  ]
}

function States(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-5 bg-background p-4">
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">Installed (up to date)</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="sm">
            <RefreshCw className="size-3.5" />
            Re-check
          </Button>
          <AgentSkillRemoveButton removing={false} disabled={false} onClick={() => {}} />
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">Installed (update available)</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm">
            <Download className="size-3.5" />
            Update
          </Button>
          <Button type="button" variant="ghost" size="sm">
            <RefreshCw className="size-3.5" />
            Re-check
          </Button>
          <AgentSkillRemoveButton removing={false} disabled={false} onClick={() => {}} />
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">Removing in progress</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled>
            <RefreshCw className="size-3.5" />
            Re-check
          </Button>
          <AgentSkillRemoveButton removing disabled={false} onClick={() => {}} />
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">Incomplete removal feedback</p>
        <AgentSkillRemoveStatus result={partialResult} onDismiss={() => {}} />
        <AgentSkillRemoveStatus result={blockedResult} onDismiss={() => {}} />
      </div>
    </div>
  )
}

export const states = defineFixture({ render: () => <States />, width: 480 })
