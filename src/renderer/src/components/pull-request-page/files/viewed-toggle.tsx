import React, { useCallback } from 'react'
import { PRViewedCheckbox } from '@/components/github/PRViewedCheckbox'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'

/** Renders each section's Viewed checkbox; marking a file viewed folds it, unmarking reopens it. */
export function usePRViewedToggleRenderer({
  fileByPath,
  pendingViewedPaths,
  onViewedChange,
  toggleSection
}: {
  fileByPath: ReadonlyMap<string, GitHubPRFile>
  pendingViewedPaths: ReadonlySet<string>
  onViewedChange: (path: string, viewed: boolean) => Promise<boolean>
  toggleSection: (index: number) => void
}): (section: DiffSection, index: number) => React.ReactNode {
  return useCallback(
    (section: DiffSection, index: number) => {
      const file = fileByPath.get(section.path)
      if (!file) {
        return null
      }
      const viewed = isPRFileViewed(file)
      const pending = pendingViewedPaths.has(file.path)
      return (
        <PRViewedCheckbox
          checked={viewed}
          pending={pending}
          filePath={file.path}
          onToggle={() => {
            if (pending) {
              return
            }
            void onViewedChange(file.path, !viewed)
            if (section.collapsed === viewed) {
              toggleSection(index)
            }
          }}
        />
      )
    },
    [fileByPath, onViewedChange, pendingViewedPaths, toggleSection]
  )
}
