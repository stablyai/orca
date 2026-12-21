import { loadConfigLayer } from './quibo-org-config.mjs'
import { scanLibrary } from './quibo-library.mjs'
import { parseLibraryFolders } from './library.mjs'
import { sampleMode } from './sample-mode.mjs'

const EMPTY = { configured: false, workflows: [], rolePacks: [], skills: [], agents: [], error: null }

export const SAMPLE_ORG_CONFIG = {
  configured: true,
  workflows: [
    {
      name: 'feature',
      steps: [
        { id: 'plan', role: 'architect', gate: true },
        { id: 'build', role: 'engineer', gate: false },
        { id: 'review', role: 'reviewer', gate: true }
      ]
    }
  ],
  rolePacks: [
    { role: 'engineer', skills: ['release'], tools: [], model: 'sonnet', environment: null }
  ],
  skills: [{ title: 'Release', path: 'skills/release/SKILL.md', summary: 'Cut a release and publish the notes.' }],
  agents: [{ title: 'Reviewer', path: 'agents/reviewer.md', summary: 'Reads a diff and flags risky changes.' }],
  error: null,
  sample: true
}

/** The org-wide checkout is the `org=` line in Library folders; it holds the org config too. */
export function orgCheckout(text) {
  return parseLibraryFolders(text).find(({ source }) => source === 'org')?.root ?? null
}

/** Read-only: the org config is changed through git, never from this panel. */
export async function readOrgConfig(root) {
  const [layer, entries] = await Promise.all([loadConfigLayer(root), scanLibrary(root, 'org')])
  const pick = (kind) =>
    entries
      .filter((entry) => entry.kind === kind)
      .map(({ title, path, summary }) => ({ title, path, summary }))
  return {
    configured: true,
    workflows: layer.workflows.map(({ name, steps }) => ({ name, steps })),
    rolePacks: layer.rolePacks.map(({ role, skills, tools, model, environment }) => ({
      role,
      skills,
      tools,
      model: model ?? null,
      environment: environment ?? null
    })),
    skills: pick('skill'),
    agents: pick('agent'),
    error: null
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerOrgConfig(orca) {
  orca.panels.handle('orgConfig', async () => {
    if (await sampleMode(orca)) {
      return SAMPLE_ORG_CONFIG
    }
    const root = orgCheckout(await orca.settings.get('libraryFolders'))
    if (!root) {
      return EMPTY
    }
    try {
      return await readOrgConfig(root)
    } catch (error) {
      return { ...EMPTY, configured: true, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
