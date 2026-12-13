// Settings › Skills, Orca Cloud part: which of this computer's skills, agents and memory reach your cloud
// workspaces. It was Settings › Orca Cloud › Skills, agents & memory; one Skills page with a scope on each
// part replaces it (.context/cloud/specs/settings-scopes.md, S6).
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroupHeader } from '../../section-layout/SettingsGroup'
import { ScopedTitle } from '../../host-scope/settings-scope-pill'
import { useAppStore } from '@/store'
import { OrcaCloudSkillsSyncPane } from '../OrcaCloudSettingsPanes'
import { SKILLS_ORCA_CLOUD_PART } from '../orca-cloud-settings-anchors'

/** Signed in only: signed out, the Skills page stays upstream's (no second sign-in card). */
export function SkillsOrcaCloudPart(): React.JSX.Element | null {
  const t = useTranslate()
  const connected = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'connected')
  if (!connected) {
    return null
  }
  return (
    <section id={SKILLS_ORCA_CLOUD_PART} className="scroll-mt-8 space-y-4">
      <SettingsGroupHeader
        className="px-0"
        title={
          <ScopedTitle
            title={t('cloudAgentConfig.title', 'Skills, agents & memory')}
            scope={{ kind: 'cloud', owner: 'you' }}
          />
        }
        description={t(
          'settings.orcaCloud.agentConfig.description',
          'Skills, slash commands, subagents, output styles and memory from Claude and Codex on this computer, synced to your cloud workspaces.'
        )}
      />
      <OrcaCloudSkillsSyncPane />
    </section>
  )
}
