// Project › Skills: the skills this project's folder carries (.agents/skills, .claude/skills), each with a
// switch for whether the project's bots load it. Off writes the project's portable
// `config.disabledSkills` (true = off), the override bots already honour (bot-project-runtime-env.ts);
// nothing else reads it yet, so the copy names bots only (.context/cloud/specs/settings-scopes.md, S6).
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { BotSkillProjectView } from '../../../../../../shared/bots/bot-skill-projects'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsScopePill } from '../../host-scope/settings-scope-pill'
import { scanBotSkillProjects } from '../../bots/use-bot-skill-projects'

/** The project's overrides with one skill turned on or off; on drops the entry (inherit). */
export function withSkillDisabled(
  current: Readonly<Record<string, boolean>> | undefined,
  name: string,
  off: boolean
): Record<string, boolean> {
  const next = { ...current }
  if (off) {
    next[name] = true
  } else {
    delete next[name]
  }
  return next
}

type Scan =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; view: BotSkillProjectView }

function useProjectSkills(repoId: string): Scan {
  const [scan, setScan] = useState<Scan>({ state: 'loading' })
  useEffect(() => {
    let current = true
    setScan({ state: 'loading' })
    // The same scan bots load skills from, read on this computer.
    void scanBotSkillProjects({ hostId: LOCAL_EXECUTION_HOST_ID }, [repoId])
      .then(([view]) => current && setScan(view ? { state: 'ready', view } : { state: 'failed' }))
      .catch(() => current && setScan({ state: 'failed' }))
    return () => {
      current = false
    }
  }, [repoId])
  return scan
}

export function ProjectSkillsSection({
  project,
  repo,
  updateProject
}: {
  project: Project
  repo: Repo
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const scan = useProjectSkills(repo.id)
  const disabled = project.config?.disabledSkills ?? {}
  const setOn = (name: string, on: boolean): void => {
    if (!updateProject) {
      return
    }
    void Promise.resolve(
      updateProject(project.id, {
        config: { ...project.config, disabledSkills: withSkillDisabled(disabled, name, !on) }
      })
    ).catch(() =>
      toast.error(t('settings.project.skills.saveFailed', 'Couldn’t save the change. Try again.'))
    )
  }
  const line = (text: string): React.JSX.Element => (
    <p data-settings-row="" className="py-3 text-sm text-muted-foreground">
      {text}
    </p>
  )
  const skills = scan.state === 'ready' ? scan.view.skills : []
  return (
    <SettingsGroup
      title={t('settings.project.skills.title', 'Skills')}
      description={t(
        'settings.project.skills.description',
        'Skills in this project’s folder. Bots that use this project load the ones that are on.'
      )}
    >
      {scan.state === 'loading'
        ? line(t('settings.project.skills.loading', 'Reading this project’s skills…'))
        : scan.state === 'failed' || scan.view.status !== 'local'
          ? line(
              t(
                'settings.project.skills.notHere',
                'Skills are read on this computer; this project’s folder isn’t here.'
              )
            )
          : skills.length === 0
            ? line(
                t(
                  'settings.project.skills.none',
                  'No skills in this project. Add them under .agents/skills or .claude/skills.'
                )
              )
            : null}
      {skills.map((skill) => {
        const on = disabled[skill.name] !== true
        return (
          <div key={skill.name} data-settings-row="" className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm font-medium">{skill.name}</span>
                {disabled[skill.name] ? <SettingsScopePill scope={{ kind: 'project' }} /> : null}
              </span>
              {skill.description ? (
                <span className="block truncate text-xs text-muted-foreground">
                  {skill.description}
                </span>
              ) : null}
            </span>
            <Switch
              checked={on}
              disabled={!updateProject}
              aria-label={skill.name}
              onCheckedChange={(next) => setOn(skill.name, next)}
            />
          </div>
        )
      })}
    </SettingsGroup>
  )
}
