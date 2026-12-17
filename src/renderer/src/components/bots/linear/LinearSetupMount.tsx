import React, { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLinearSetupRecord } from '@/lib/bot-linear-setup-record'

const LinearSetupSurface = lazyWithRetry(
  () => import('./LinearSetupSurface').then((module) => ({ default: module.LinearSetupSurface })),
  { reloadKey: 'linear-setup-surface' }
)

/** Always mounted, so a Linear setup in progress outlives the right sidebar; nothing loads until opened. */
export function LinearSetupMount(): React.JSX.Element | null {
  const record = useLinearSetupRecord()
  return record ? (
    <Suspense fallback={null}>
      <LinearSetupSurface key={record.key} record={record} />
    </Suspense>
  ) : null
}
