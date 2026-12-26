import { defineMethod } from '../../core'
import { RepoIconDataUrlsParams } from '../../../../../shared/sidebar-list/catalog/repo-icon-data-urls-contract'

// In every build: the phone's legacy list reads icons by the ids repo.list carries.
export const SIDEBAR_REPO_ICON_METHODS = [
  defineMethod({
    name: 'sidebarInputs.repoIcons',
    permission: 'workspace',
    share: 'not-shared',
    // The desktop's own repo icons, as small data URLs.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: RepoIconDataUrlsParams,
    handler: async ({ ids }, { runtime }) => runtime.parts.sidebar.repoIconDataUrls.read(ids)
  })
]
