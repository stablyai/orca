import type React from 'react'
import { Zap } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgAutomations } from './use-quibo-org-automations'

/** The selected organisation's automations; what could not be read or placed is said, not left out. */
export function QuiboHomeAutomations({
  automations: { items, unplaced, unread, loading },
  orgName,
  onConfigure
}: {
  automations: QuiboOrgAutomations
  orgName: string | null
  onConfigure: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const notes = [
    unread.length > 0
      ? t(
          'quibo.shell.home.automationsUnread',
          'Could not read the automations of {{computers}}.',
          {
            computers: unread.join(', ')
          }
        )
      : null,
    unplaced > 0
      ? t(
          'quibo.shell.home.automationsUnplaced',
          '{{count}} more are not tied to one organisation.',
          { count: unplaced, defaultValue_one: '{{count}} more is not tied to one organisation.' }
        )
      : null
  ].filter((note) => note !== null)
  return (
    <section
      data-testid="quibo-home-automations"
      className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4"
    >
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
          <Zap className="size-3.5 text-[#a1a1aa]" />
          <span>{t('quibo.shell.home.recentAutomations', 'Recent automations')}</span>
        </div>
        <button
          type="button"
          onClick={onConfigure}
          className="text-[11.5px] text-[#a1a1aa] transition-colors hover:text-[#ececef]"
        >
          {t('quibo.shell.home.configure', 'Configure →')}
        </button>
      </div>
      {items.length === 0 && (loading || unread.length === 0) ? (
        <div className="flex flex-1 items-center justify-center rounded-md border border-[#1c1c20] bg-[#101012] p-5 text-center text-[12px] text-[#6e6e77]">
          {loading
            ? t('quibo.shell.home.automationsLoading', 'Reading automations…')
            : orgName
              ? t(
                  'quibo.shell.home.noAutomationsOrg',
                  'No scheduled automations for {{organisation}}.',
                  { organisation: orgName }
                )
              : t('quibo.shell.home.noAutomationsAny', 'No scheduled automations yet.')}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {items.slice(0, 4).map((auto) => (
            <div
              key={auto.id}
              className="flex items-center justify-between rounded-md border border-[#1c1c20] bg-[#101012] px-3 py-2 text-[12px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`size-1.5 shrink-0 rounded-full ${auto.active ? 'bg-[#34d399]' : 'bg-[#71717a]'}`}
                />
                <span className="truncate text-[#ececef]">{auto.name}</span>
              </div>
              <span className="ml-2 shrink-0 font-mono text-[11px] text-[#6e6e77]">
                {auto.subtitle}
              </span>
            </div>
          ))}
        </div>
      )}
      {notes.length > 0 ? (
        <p role="status" className="mt-2 text-2xs text-muted-foreground">
          {notes.join(' ')}
        </p>
      ) : null}
    </section>
  )
}
