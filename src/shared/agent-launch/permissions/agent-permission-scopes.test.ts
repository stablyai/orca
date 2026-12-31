import { describe, expect, it } from 'vitest'
import {
  applyFolderAgentPermission,
  applyProjectAgentPermission,
  folderPermissionRuleMatchDepth,
  normalizeAgentPermissionFolderPath,
  normalizeAgentPermissionFolders,
  normalizeAgentPermissionProjects,
  removeFolderAgentPermission,
  removeProjectAgentPermission,
  resolveScopedAgentPermission
} from './agent-permission-scopes'
import {
  configuredChatPermissionMode,
  resolveNewChatPermissionForSettings
} from './agent-chat-permission-mode'
import { resolveAgentStartupPlanInputs } from '../startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../startup/tui-agent-startup'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings
} from '../choices/agent-launch-settings'
import { structuredLaunchRequestedOptions } from '../../native-chat/input/session-options/native-chat-session-option-defaults'
import { structuredAgentSessionOptionView } from '../../agent-session/options/view/structured-agent-session-option-view'
import { createStructuredAgentSessionOptionState } from '../../agent-session/options/structured-agent-session-options'
import {
  agentPickerChoiceSeeds,
  resolveAgentPickerPermissionScope
} from '../picker/agent-launch-picker-defaults'
import type { AgentPermissionSettings } from './tui-agent-permission-choice'

describe('agent permission scope path validation and matching', () => {
  it('normalizes valid absolute POSIX and Windows paths and rejects relative or traversal rules', () => {
    expect(normalizeAgentPermissionFolderPath('/home/user/project-a/')).toBe('/home/user/project-a')
    expect(normalizeAgentPermissionFolderPath('/')).toBe('/')
    expect(normalizeAgentPermissionFolderPath('c:/Users/Dev/App/')).toBe('C:\\Users\\Dev\\App')
    expect(normalizeAgentPermissionFolderPath('C:\\')).toBe('C:\\')
    expect(normalizeAgentPermissionFolderPath('\\\\wsl$\\Ubuntu\\home\\dev\\app\\')).toBe(
      '\\\\wsl$\\Ubuntu\\home\\dev\\app'
    )

    expect(normalizeAgentPermissionFolderPath('')).toBeNull()
    expect(normalizeAgentPermissionFolderPath('   ')).toBeNull()
    expect(normalizeAgentPermissionFolderPath('relative/path')).toBeNull()
    expect(normalizeAgentPermissionFolderPath('./project-a')).toBeNull()
    expect(normalizeAgentPermissionFolderPath('../project-a')).toBeNull()
    expect(normalizeAgentPermissionFolderPath('C:relative')).toBeNull()
    expect(normalizeAgentPermissionFolderPath('/home/user/\0bad')).toBeNull()
    expect(
      normalizeAgentPermissionFolderPath('/home/user/project-a/../outside', {
        rejectTraversal: true
      })
    ).toBeNull()
    expect(normalizeAgentPermissionFolderPath('/home/user/project-a/../outside')).toBe(
      '/home/user/outside'
    )
  })

  it('enforces path-segment boundaries and platform case rules', () => {
    expect(folderPermissionRuleMatchDepth('/home/user/project-a', '/home/user/project-a')).toBe(3)
    expect(
      folderPermissionRuleMatchDepth('/home/user/project-a', '/home/user/project-a/packages/api')
    ).toBe(3)
    expect(
      folderPermissionRuleMatchDepth('/home/user/project-a', '/home/user/project-a-other')
    ).toBeNull()
    expect(
      folderPermissionRuleMatchDepth('/home/user/project-a', '/home/user/Project-A')
    ).toBeNull()
    expect(folderPermissionRuleMatchDepth('/', '/home/user/anything')).toBe(0)

    expect(folderPermissionRuleMatchDepth('C:\\Users\\Dev\\App', 'c:/users/dev/app/sub/dir')).toBe(
      3
    )
    expect(
      folderPermissionRuleMatchDepth('C:\\Users\\Dev\\App', 'C:\\Users\\Dev\\App-Other')
    ).toBeNull()
    expect(folderPermissionRuleMatchDepth('/home/user/app', 'C:\\home\\user\\app')).toBeNull()
  })

  it('normalizes project and folder maps strictly and strips empty entries', () => {
    expect(
      normalizeAgentPermissionProjects({
        'proj-a': {
          default: 'full-access',
          overrides: { claude: 'ask', invalid: 'full-access', codex: 'bogus' }
        },
        '': { default: 'ask' },
        'empty-proj': { overrides: { claude: 'invalid-mode' } }
      })
    ).toEqual({
      'proj-a': {
        default: 'full-access',
        overrides: { claude: 'ask' }
      }
    })

    expect(
      normalizeAgentPermissionFolders({
        '/home/user/project-a/': { overrides: { antigravity: 'full-access' } },
        'relative/bad': { default: 'full-access' },
        '/home/user/project-a/../escape': { default: 'full-access' },
        '/home/user/empty': {}
      })
    ).toEqual({
      '/home/user/project-a': { overrides: { antigravity: 'full-access' } }
    })
  })
})

describe('5-level scoped agent permission resolution precedence', () => {
  const baseSettings: AgentPermissionSettings = {
    agentPermissionDefault: 'own',
    agentPermissionOverrides: {
      claude: 'ask',
      codex: 'accept-edits'
    },
    agentPermissionProjects: {
      'proj-a': {
        default: 'auto',
        overrides: {
          claude: 'full-access'
        }
      }
    },
    agentPermissionFolders: {
      '/home/user': {
        default: 'ask'
      },
      '/home/user/project-a': {
        default: 'accept-edits',
        overrides: {
          antigravity: 'full-access'
        }
      },
      '/home/user/project-a/packages/infra': {
        default: 'ask',
        overrides: {
          claude: 'own'
        }
      }
    }
  }

  it('enforces exact 5-level order: explicit > scope+agent > scope default > global agent > global default', () => {
    // Level 1: explicit chat/launch choice wins over every scope rule.
    expect(
      resolveScopedAgentPermission(
        'claude',
        baseSettings,
        {
          projectId: 'proj-a',
          projectName: 'Project A',
          projectRootPath: '/home/user/project-a',
          cwd: '/home/user/project-a/packages/infra'
        },
        'full-access'
      )
    ).toEqual({
      choice: 'full-access',
      source: 'explicit'
    })

    // Level 2: deepest folder + agent override wins over outer folder, project, and global.
    expect(
      resolveScopedAgentPermission('claude', baseSettings, {
        projectId: 'proj-a',
        projectName: 'Project A',
        projectRootPath: '/home/user/project-a',
        cwd: '/home/user/project-a/packages/infra/terraform'
      })
    ).toEqual({
      choice: 'own',
      source: 'folder-agent',
      scopeOrigin: 'folder',
      scopeKey: '/home/user/project-a/packages/infra',
      scopeLabel: '/home/user/project-a/packages/infra'
    })

    // Level 3: deepest folder default beats outer folder and project when agent has no override there.
    expect(
      resolveScopedAgentPermission('antigravity', baseSettings, {
        projectId: 'proj-a',
        projectName: 'Project A',
        projectRootPath: '/home/user/project-a',
        cwd: '/home/user/project-a/packages/infra'
      })
    ).toEqual({
      choice: 'ask',
      source: 'folder-default',
      scopeOrigin: 'folder',
      scopeKey: '/home/user/project-a/packages/infra',
      scopeLabel: '/home/user/project-a/packages/infra'
    })

    // Level 2 (project + agent) beats project default and broader ancestor folder (/home/user).
    expect(
      resolveScopedAgentPermission('claude', baseSettings, {
        projectId: 'proj-a',
        projectName: 'Project A',
        projectRootPath: '/home/user/project-a',
        cwd: '/home/user/orca/workspaces/proj-a/feat-1'
      })
    ).toEqual({
      choice: 'full-access',
      source: 'project-agent',
      scopeOrigin: 'project',
      scopeKey: 'proj-a',
      scopeLabel: 'Project A'
    })

    // Level 3 (project default) applies to project worktrees outside repo root.
    expect(
      resolveScopedAgentPermission('codex', baseSettings, {
        projectId: 'proj-a',
        projectName: 'Project A',
        projectRootPath: '/home/user/project-a',
        cwd: '/home/user/orca/workspaces/proj-a/feat-1'
      })
    ).toEqual({
      choice: 'auto',
      source: 'project-default',
      scopeOrigin: 'project',
      scopeKey: 'proj-a',
      scopeLabel: 'Project A'
    })

    // Level 4: global per-agent override when no project/folder matches.
    expect(
      resolveScopedAgentPermission('claude', baseSettings, {
        cwd: '/srv/other-repo'
      })
    ).toEqual({
      choice: 'ask',
      source: 'global-agent'
    })

    // Level 5: global default when no scope or global agent override matches.
    expect(
      resolveScopedAgentPermission('antigravity', baseSettings, {
        cwd: '/srv/other-repo'
      })
    ).toEqual({
      choice: 'own',
      source: 'global-default'
    })
  })

  it('never matches sibling directory prefixes', () => {
    const settings: AgentPermissionSettings = {
      agentPermissionDefault: 'own',
      agentPermissionFolders: {
        '/home/user/project-a': {
          overrides: { antigravity: 'full-access' }
        }
      }
    }
    expect(
      resolveScopedAgentPermission('antigravity', settings, {
        cwd: '/home/user/project-a-other'
      })
    ).toEqual({
      choice: 'own',
      source: 'global-default'
    })
  })

  it('falls through partial folder overrides to enclosing folder or global rules', () => {
    const settings: AgentPermissionSettings = {
      agentPermissionDefault: 'own',
      agentPermissionOverrides: { codex: 'ask' },
      agentPermissionFolders: {
        '/home/user/project-a': {
          default: 'accept-edits'
        },
        '/home/user/project-a/sub': {
          overrides: { claude: 'full-access' }
        }
      }
    }
    expect(
      resolveScopedAgentPermission('claude', settings, { cwd: '/home/user/project-a/sub' })
    ).toMatchObject({ choice: 'full-access', source: 'folder-agent' })
    expect(
      resolveScopedAgentPermission('codex', settings, { cwd: '/home/user/project-a/sub' })
    ).toMatchObject({
      choice: 'accept-edits',
      source: 'folder-default',
      scopeKey: '/home/user/project-a'
    })
  })
})

describe('chat, terminal, and launch settings integration', () => {
  it('resolves scoped chat permissions with origin and lets explicit picks override', () => {
    const settings: AgentPermissionSettings = {
      agentPermissionDefault: 'ask',
      agentPermissionProjects: {
        'proj-a': { default: 'full-access' }
      }
    }
    expect(
      resolveNewChatPermissionForSettings('claude', settings, null, {
        projectId: 'proj-a',
        projectName: 'Project A'
      })
    ).toEqual({
      choice: 'full-access',
      fellBackFrom: null,
      scopeOrigin: 'project',
      scopeLabel: 'Project A'
    })
    expect(
      configuredChatPermissionMode('claude', 'ask', settings, null, {
        projectId: 'proj-a'
      })
    ).toBe('ask')
    expect(
      configuredChatPermissionMode('claude', undefined, settings, null, {
        projectId: 'proj-a'
      })
    ).toBe('full-access')
  })

  it('applies scoped permissions to terminal startup plan inputs and lets explicit sessionOptions win', () => {
    const settings = {
      agentPermissionDefault: 'ask' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        '/home/user/project-a': {
          overrides: { claude: 'full-access' as const }
        }
      }
    }
    const inProjectA = resolveAgentStartupPlanInputs({
      agent: 'claude',
      settings,
      platform: 'linux',
      isRemote: false,
      shell: 'posix',
      permissionScope: { cwd: '/home/user/project-a/sub' }
    })
    const inOther = resolveAgentStartupPlanInputs({
      agent: 'claude',
      settings,
      platform: 'linux',
      isRemote: false,
      shell: 'posix',
      permissionScope: { cwd: '/home/user/project-b' }
    })
    const explicitAskInProjectA = resolveAgentStartupPlanInputs({
      agent: 'claude',
      settings,
      platform: 'linux',
      isRemote: false,
      shell: 'posix',
      sessionOptions: { permissionMode: 'ask' },
      permissionScope: { cwd: '/home/user/project-a/sub' }
    })
    const planA = buildAgentStartupPlan({
      ...inProjectA,
      prompt: '',
      allowEmptyPromptLaunch: true
    })
    const planOther = buildAgentStartupPlan({
      ...inOther,
      prompt: '',
      allowEmptyPromptLaunch: true
    })
    const planExplicitAskInA = buildAgentStartupPlan({
      ...explicitAskInProjectA,
      prompt: '',
      allowEmptyPromptLaunch: true
    })
    expect(planA?.launchCommand).toContain('--dangerously-skip-permissions')
    expect(planOther?.launchCommand).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(planExplicitAskInA?.launchCommand).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(planExplicitAskInA?.launchCommand).not.toContain('--dangerously-skip-permissions')
  })

  it('projects and mutates project and folder overrides via AgentLaunchSettings without losing unrelated entries', () => {
    const initial = {
      agentPermissionDefault: 'own' as const,
      agentPermissionOverrides: {},
      agentPermissionProjects: {},
      agentPermissionFolders: {}
    }
    const step1 = {
      ...initial,
      ...agentLaunchSettingsMutationUpdates(
        initial,
        {
          type: 'project-permission',
          projectId: 'proj-a',
          choice: 'full-access'
        },
        'linux'
      )
    }
    const step2 = {
      ...step1,
      ...agentLaunchSettingsMutationUpdates(
        step1,
        {
          type: 'folder-permission',
          folderPath: '/home/user/project-a/',
          agent: 'antigravity',
          choice: 'full-access'
        },
        'linux'
      )
    }
    const projected = projectAgentLaunchSettings(step2, 'linux')
    expect(projected.agentPermission?.projects).toEqual({
      'proj-a': { default: 'full-access' }
    })
    expect(projected.agentPermission?.folders).toEqual({
      '/home/user/project-a': { overrides: { antigravity: 'full-access' } }
    })

    const clearedProject = {
      ...step2,
      ...applyProjectAgentPermission(step2, 'proj-a', 'inherit')
    }
    expect(clearedProject.agentPermissionProjects).toEqual({})
    expect(clearedProject.agentPermissionFolders).toEqual({
      '/home/user/project-a': { overrides: { antigravity: 'full-access' } }
    })

    const clearedFolder = {
      ...clearedProject,
      ...removeFolderAgentPermission(clearedProject, '/home/user/project-a')
    }
    expect(clearedFolder.agentPermissionFolders).toEqual({})

    expect(() => applyFolderAgentPermission(initial, 'relative/folder', 'full-access')).toThrow()
    expect(removeProjectAgentPermission(step1, 'proj-a').agentPermissionProjects).toEqual({})
  })

  it('omits lexical seeded permissionMode from structuredLaunchRequestedOptions when user only picks a model', () => {
    const modelOnly = structuredLaunchRequestedOptions({
      explicit: { model: 'claude-sonnet-4-6' },
      held: {},
      seed: { model: 'claude-opus-4-6', permissionMode: 'full-access' }
    })
    expect(modelOnly).toEqual({ model: 'claude-sonnet-4-6' })
    expect(modelOnly?.permissionMode).toBeUndefined()

    const explicitPermission = structuredLaunchRequestedOptions({
      explicit: { model: 'claude-sonnet-4-6', permissionMode: 'ask' },
      held: {},
      seed: { model: 'claude-opus-4-6', permissionMode: 'full-access' }
    })
    expect(explicitPermission).toEqual({
      model: 'claude-sonnet-4-6',
      permissionMode: 'ask'
    })

    const heldPermission = structuredLaunchRequestedOptions({
      explicit: { model: 'claude-sonnet-4-6' },
      held: { permissionMode: 'accept-edits' },
      seed: { permissionMode: 'full-access' }
    })
    expect(heldPermission).toEqual({
      model: 'claude-sonnet-4-6',
      permissionMode: 'accept-edits'
    })

    // Display option view still preserves the seeded permission for UI display before host answer arrives.
    const view = structuredAgentSessionOptionView(
      createStructuredAgentSessionOptionState('claude'),
      { permissionMode: 'full-access' },
      {},
      { model: 'claude-sonnet-4-6' }
    )
    expect(view.permissionMode).toBe('full-access')
  })

  it('prefers trimmed non-empty launchCwd over workspace and repo root in picker permission scope', () => {
    const repo = { id: 'repo-1', path: '/repo', displayName: 'Repo' }
    const workspace = { repoId: 'repo-1', path: '/repo' }
    const settings: AgentPermissionSettings = {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        '/repo/restricted': { default: 'ask' }
      }
    }

    const narrowedScope = resolveAgentPickerPermissionScope(repo, workspace, '  /repo/restricted  ')
    expect(narrowedScope).toEqual({
      projectId: 'repo-1',
      projectRootPath: '/repo',
      projectName: 'Repo',
      cwd: '/repo/restricted'
    })
    const narrowedSeeds = agentPickerChoiceSeeds('claude', settings, 'configured', narrowedScope)
    expect(narrowedSeeds.terminal.permissionMode).toBe('ask')
    expect(narrowedSeeds.structured.permissionMode).toBe('ask')

    // Whitespace-only or empty launchCwd falls back to workspace path, then repo path.
    expect(resolveAgentPickerPermissionScope(repo, workspace, '   ').cwd).toBe('/repo')
    expect(resolveAgentPickerPermissionScope(repo, undefined, '').cwd).toBe('/repo')
  })
})
