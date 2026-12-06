import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import type { PRCheckRunDetails } from '../../../../../../src/shared/github/checks/check-types'
import { presentCheckDetail, type CheckDetailJob } from './pr-check-detail-content'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { ScrollView, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Spinner } from '../../../../ui/components/Progress'

// Cache detail after first expansion; loading/error track only in-flight read.
export type DetailEntry =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; details: PRCheckRunDetails | null }

// Match desktop check conclusion/summary/annotations/failed jobs; keep output muted and scrollable to bound sidebar layout.
export function PRCheckDetailView({ entry }: { entry: DetailEntry | undefined }) {
  const t = useMobileTranslation()
  if (!entry || entry.status === 'loading') {
    return (
      <View className={AREA}>
        <Spinner />
      </View>
    )
  }
  if (entry.status === 'error') {
    return (
      <View className={AREA}>
        <Text variant="footnote" tone="muted">
          {entry.message}
        </Text>
      </View>
    )
  }
  if (!entry.details) {
    return (
      <View className={AREA}>
        <Text variant="footnote" tone="muted">
          {t('pullRequest.prCheckDetail.noDetails', 'No details available.')}
        </Text>
      </View>
    )
  }

  const content = presentCheckDetail(entry.details, t)
  const isEmpty =
    content.summaryLines.length === 0 &&
    content.annotations.length === 0 &&
    content.jobs.length === 0

  return (
    <View className={AREA}>
      {isEmpty ? (
        <Text variant="footnote" tone="muted">
          {t('pullRequest.prCheckDetail.noDetails', 'No details available.')}
        </Text>
      ) : (
        <>
          {content.summaryLines.map((line) => (
            <Text key={line} variant="footnote" tone="muted">
              {line}
            </Text>
          ))}
          {content.annotations.length > 0 ? (
            <DetailGroup>
              <Text variant="footnote" tone="muted" accessibilityRole="header">
                {t('pullRequest.prCheckDetail.annotations', 'Annotations')}
              </Text>
              {content.annotations.map((annotation, index) => (
                <View key={index}>
                  <Text variant="mono" tone="muted" numberOfLines={1}>
                    {annotation.locator}
                    {annotation.level ? ` · ${annotation.level}` : ''}
                  </Text>
                  {annotation.title ? (
                    <Text variant="footnote" weight="semibold">
                      {annotation.title}
                    </Text>
                  ) : null}
                  <Text variant="footnote" tone="muted">
                    {annotation.message}
                  </Text>
                </View>
              ))}
              {content.annotationsTruncated ? (
                <Text variant="footnote" tone="muted">
                  {t(
                    'pullRequest.prCheckDetail.annotationsTruncated',
                    'Showing first 20 annotations'
                  )}
                </Text>
              ) : null}
            </DetailGroup>
          ) : null}
          {content.jobs.length > 0 ? (
            <DetailGroup>
              <Text variant="footnote" tone="muted" accessibilityRole="header">
                {content.jobsLabel}
              </Text>
              {content.jobs.map((job, index) => (
                <JobRow key={index} job={job} />
              ))}
              {content.jobsTruncated ? (
                <Text variant="footnote" tone="muted">
                  {t('pullRequest.prCheckDetail.jobsTruncated', 'Showing first 100 jobs')}
                </Text>
              ) : null}
            </DetailGroup>
          ) : null}
        </>
      )}
    </View>
  )
}

// Detail under the failure: 16 in, quiet footnotes.
const AREA = 'gap-1 pb-1 pl-4'

// A group of the detail under a hairline: the annotations, then the jobs.
function DetailGroup({ children }: { children: ReactNode }) {
  return (
    <View className="gap-1 pt-2">
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      {children}
    </View>
  )
}

function JobRow({ job }: { job: CheckDetailJob }) {
  return (
    <View>
      <View className="flex-row justify-between gap-2 pl-2">
        <Text variant="footnote" weight="semibold" numberOfLines={1} className="shrink">
          {job.name}
        </Text>
        <Text variant="footnote" tone="muted">
          {job.state}
        </Text>
      </View>
      {job.failedSteps.map((step) => (
        <View key={`${step.name}\0${step.state}`} className="flex-row justify-between gap-2 pl-2">
          <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
            {step.name}
          </Text>
          <Text variant="footnote" tone="muted">
            {step.state}
          </Text>
        </View>
      ))}
      {job.logTail ? (
        // A raised monospace log tail that scrolls, so long output can't push the screen away.
        <ScrollView className="max-h-40 rounded-md bg-fill px-2 py-1" nestedScrollEnabled>
          <Text variant="mono" tone="muted">
            {job.logTail}
          </Text>
        </ScrollView>
      ) : null}
    </View>
  )
}
