import type React from 'react'
import { CaseSensitive, GitBranch, Github, Gitlab, Sparkles } from 'lucide-react'

import { ItsaplanIcon } from '@/components/icons/ItsaplanIcon'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SmartNameMode } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import { LinearIcon } from '@/components/icons/LinearIcon'

export type MrStateFilter = 'opened' | 'merged' | 'closed' | 'all'

export type SmartWorkspaceNameModeOption = {
  id: SmartNameMode
  label: string
  Icon: React.ComponentType<{ className?: string }>
}

export function getMrStateFilters(
  t: Translate = translate
): { id: MrStateFilter; label: string }[] {
  return [
    {
      id: 'opened',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.622864b52a', 'Open')
    },
    {
      id: 'merged',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.2319d87718', 'Merged')
    },
    {
      id: 'closed',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.6fad211c66', 'Closed')
    },
    {
      id: 'all',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.26824f60dd', 'All')
    }
  ]
}

export function getSmartWorkspaceNameModes(
  t: Translate = translate
): SmartWorkspaceNameModeOption[] {
  return [
    {
      id: 'smart',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.b3c60c2b7c', 'Smart'),
      Icon: Sparkles
    },
    {
      id: 'github',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.0a180280bd', 'GitHub'),
      Icon: Github
    },
    {
      id: 'linear',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.7a47af0565', 'Linear'),
      Icon: LinearIcon
    },
    {
      id: 'jira',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.jiraMode', 'Jira'),
      Icon: JiraIcon
    },
    {
      id: 'itsaplan',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.itsaplanMode', "It's a Plan"),
      Icon: ItsaplanIcon
    },
    {
      id: 'gitlab',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.2cfc6be192', 'GitLab'),
      Icon: Gitlab
    },
    {
      id: 'branches',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.2e4c7c95fe', 'Branch'),
      Icon: GitBranch
    },
    {
      id: 'text',
      label: t('auto.components.new.workspace.SmartWorkspaceNameField.6f07a18604', 'Name'),
      Icon: CaseSensitive
    }
  ]
}
