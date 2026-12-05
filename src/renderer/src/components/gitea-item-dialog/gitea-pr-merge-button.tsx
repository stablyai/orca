import { ChevronDown, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { GiteaMergeMethod } from '../../../../shared/gitea/gitea-types'
import { useTranslate } from '@/i18n/use-translate'
import { giteaStatusLabel } from './gitea-status-label'

const MERGE_METHODS: GiteaMergeMethod[] = ['merge', 'squash', 'rebase']

type GiteaPrMergeButtonProps = {
  mergeable: boolean | undefined
  merging: boolean
  disabled?: boolean
  onMerge: (method: GiteaMergeMethod) => void
}

export function GiteaPrMergeButton({
  mergeable,
  merging,
  disabled = false,
  onMerge
}: GiteaPrMergeButtonProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="ml-auto">
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" disabled={disabled || merging || mergeable === false}>
            {merging ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {mergeable === false
              ? t('auto.components.gitea.pr.merge.button.2378ab4908', 'Conflicts')
              : t('auto.components.gitea.pr.merge.button.8e662b9b6b', 'Merge')}
            <ChevronDown className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-40">
          <div className="p-1">
            <div className="p-1">
              {MERGE_METHODS.map((method) => (
                <button
                  key={giteaStatusLabel(method)}
                  type="button"
                  onClick={() => onMerge(method)}
                  className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-[12px] capitalize hover:bg-accent"
                >
                  {giteaStatusLabel(method)}
                </button>
              ))}
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
