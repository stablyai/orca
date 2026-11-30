import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'

const BAR = 'block max-w-full rounded bg-muted-foreground/15'

function Lines({ widths }: { widths: readonly [string, string][] }): React.JSX.Element {
  return (
    <>
      {widths.map(([width, max]) => (
        <div key={width + max} className="flex h-[18px] items-center">
          <span className={cn(BAR, 'h-2.5', width, max)} />
        </div>
      ))}
    </>
  )
}

/** The item page's layout while it reads: title, its meta line, then the labeled blocks. */
export function BotItemLoading(): React.JSX.Element {
  const t = useTranslate()
  const label = 'mb-1 text-xs text-muted-foreground'
  return (
    <div aria-busy="true" className="min-h-0 flex-1 overflow-hidden">
      <div aria-hidden="true" className="flex min-h-full flex-col">
        <div
          className={cn(
            'flex shrink-0 flex-col border-b border-border/60 pt-1 pb-2.5',
            BOT_ITEM_GUTTER
          )}
        >
          <div className="flex h-[21px] items-center">
            <span className={cn(BAR, 'h-3.5 w-3/4 max-w-[365px]')} />
          </div>
          <div className="mt-1 flex h-4 items-center">
            <span className={cn(BAR, 'h-2.5 w-[55%] max-w-[250px]')} />
          </div>
        </div>
        <div className={cn('flex flex-1 flex-col gap-4 pt-3 pb-2', BOT_ITEM_GUTTER)}>
          <div>
            <div className={label}>{t('bots.items.view.doneWhen', 'Done when')}</div>
            <Lines
              widths={[
                ['w-[90%]', 'max-w-[420px]'],
                ['w-[55%]', 'max-w-[250px]']
              ]}
            />
          </div>
          <div>
            <div className={label}>{t('bots.items.view.links', 'Links')}</div>
            <Lines
              widths={[
                ['w-[70%]', 'max-w-[320px]'],
                ['w-[50%]', 'max-w-[220px]']
              ]}
            />
          </div>
          <div>
            <div className={label}>{t('bots.items.view.activity', 'Activity')}</div>
            <Lines
              widths={[
                ['w-[55%]', 'max-w-[245px]'],
                ['w-[36%]', 'max-w-[150px]']
              ]}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
