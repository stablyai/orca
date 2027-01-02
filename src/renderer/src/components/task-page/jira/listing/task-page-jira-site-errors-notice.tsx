import { Trans } from 'react-i18next'
import { Info } from 'lucide-react'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import type { JiraSiteError } from '#shared/jira/jira-types'
import { JiraReadFailureLine } from '../jira-read-failure-line'
import { toJiraSiteLoadError } from './task-page-jira-load-state'

/** One line naming the Jira sites whose issues are missing from the list or board below it. */
export function TaskPageJiraSiteErrorsNotice({
  errors
}: {
  errors: readonly JiraSiteError[]
}): React.JSX.Element {
  const t = useTranslate()
  const only = errors.length === 1 ? errors[0] : null
  return (
    <div role="status">
      {errors.length > 0 ? (
        <JiraReadFailureLine
          // Other sites have other reasons, so Details starts closed.
          key={errors
            .map((error) => error.siteId)
            .sort()
            .join()}
          className="border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1.5 text-xs"
          icon={<Info className="mt-[5px] size-3.5 flex-none" />}
          sentence={
            // Parts sit in the row with Details, so only the address gives way and nothing overlaps.
            <p className="contents whitespace-pre leading-6">
              {only ? (
                <Trans
                  i18n={i18n}
                  defaults={t('jira.failedRead.site', "Couldn't load issues from <address/>.")}
                  components={{
                    address: (
                      <TruncatedSidebarLabel
                        text={only.siteHost}
                        tooltipSide="top"
                        tooltipSideOffset={4}
                        className={only.siteHost.length > 9 ? 'min-w-[9ch]' : 'shrink-0'}
                      />
                    )
                  }}
                />
              ) : (
                t('jira.failedRead.sites', "Couldn't load issues from {{count}} Jira sites.", {
                  count: errors.length,
                  defaultValue_one: "Couldn't load issues from {{count}} Jira site."
                })
              )}
            </p>
          }
          reasons={errors.map((error) => {
            const { title } = toJiraSiteLoadError(error)
            return only ? title : `${error.siteHost}: ${title}`
          })}
        />
      ) : null}
    </div>
  )
}
