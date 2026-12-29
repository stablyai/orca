import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { keepFocusOnPress } from '../../viewport/scroll/native-chat-floating-button'

export type ThreadGoalTab = 'check' | 'original'

const READING_CLASS =
  'native-chat-goal-scroll scrollbar-sleek max-h-[min(--spacing(60),30cqh)] overflow-y-auto px-3 pt-2 pb-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
const TEXT_CLASS =
  'flex max-w-prose flex-col items-start gap-2 text-sm leading-(--chat-prose-line-height) whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]'

/** The agent's latest check and the goal, each exactly as written. */
export function NativeChatThreadGoalDetails({
  lastCheck,
  objective,
  tab,
  onTabChange
}: {
  lastCheck: string | undefined
  objective: React.ReactNode
  tab: ThreadGoalTab
  onTabChange: (tab: ThreadGoalTab) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (!lastCheck) {
    return (
      <div className={READING_CLASS}>
        <div className={TEXT_CLASS}>{objective}</div>
      </div>
    )
  }
  const tabs = [
    { value: 'check', label: t('components.native-chat.goal.last-check', 'Latest check') },
    { value: 'original', label: t('components.native-chat.goal.original', 'Original goal') }
  ] as const
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTabChange(value === 'check' ? 'check' : 'original')}
      className="gap-0"
    >
      <TabsList
        variant="line"
        size="header"
        className="mx-3 h-auto! flex-wrap justify-start gap-y-0"
      >
        {tabs.map(({ value, label }) => (
          <TabsTrigger
            key={value}
            value={value}
            className="h-7!"
            // The tab switches on press; keeping focus still leaves the caret in the message box.
            onMouseDown={(event) => {
              if (event.button === 0 && !event.ctrlKey) {
                keepFocusOnPress(event)
                onTabChange(value)
              }
            }}
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="check" className={READING_CLASS}>
        <div className={TEXT_CLASS}>{lastCheck}</div>
      </TabsContent>
      <TabsContent value="original" className={READING_CLASS}>
        <div className={TEXT_CLASS}>{objective}</div>
      </TabsContent>
    </Tabs>
  )
}
