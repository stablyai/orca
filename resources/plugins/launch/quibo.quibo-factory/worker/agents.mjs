import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import {
  createDefinition,
  DefinitionError,
  HubConfigError,
  listDisabledDefinitions,
  openDefinition,
  readAgentDefinitions,
  readReviewState,
  saveDefinition,
  setDefinitionEnabled
} from './quibo-core.mjs'

const MAX_PROMPT = 32 * 1024
const MAX_SUMMARY = 300

const EMPTY = {
  project: null,
  error: null,
  base: null,
  agents: [],
  skills: [],
  mcpServers: [],
  instructions: [],
  disabled: [],
  key: '',
  problems: []
}

const clip = (value, max = MAX_SUMMARY) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

// Hub config errors are the only ones known not to quote file content.
const safeMessage = (error, fallback = 'Cannot read the agent definitions') =>
  error instanceof HubConfigError || error instanceof DefinitionError ? error.message : fallback

/** Ties an edit to the project it was opened in, without giving the view a path to act on. */
const projectKey = (root) => createHash('sha256').update(root).digest('hex').slice(0, 16)

/** The root comes from the selected project; the view can never name one. */
async function read(session) {
  const active = await session()
  if (!active) {
    return null
  }
  const { root, agents: paths } = active.config
  const found = await readAgentDefinitions({ root, paths })
  const listed = [...found.agents, ...found.skills, ...found.mcpServers].map((entry) => entry.path)
  const review = await readReviewState(root, [...new Set([...listed, ...found.instructions])])
  const unreviewed = new Set(review.unreviewed)
  const file = (path) => ({
    path,
    link: review.links[path] ?? null,
    unreviewed: unreviewed.has(path)
  })
  const disabled = await listDisabledDefinitions({ root, paths })
  const project = basename(root) || root
  return { project, key: projectKey(root), found, disabled, base: review.base, file }
}

/** Runs one change in the selected project; `input.key` must still name that project. */
async function change(session, input, run) {
  try {
    const active = await session()
    if (!active || projectKey(active.config.root) !== input?.key) {
      return { error: 'The selected project changed. Refresh and try again.' }
    }
    const { root, agents: paths } = active.config
    const kind = input.kind === 'skill' ? 'skill' : 'agent'
    return { error: null, ...(await run({ root, paths, kind })) }
  } catch (error) {
    return { error: safeMessage(error, 'Cannot change that file') }
  }
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {() => Promise<any>} session
 */
export function registerAgents(orca, session) {
  orca.panels.handle('agents', async () => {
    try {
      const result = await read(session)
      if (!result) {
        return EMPTY
      }
      const { project, key, found, disabled, base, file } = result
      return {
        project,
        error: null,
        base,
        agents: found.agents.map((agent) => ({
          ...file(agent.path),
          name: clip(agent.name),
          description: clip(agent.description),
          model: agent.model
        })),
        skills: found.skills.map((skill) => ({
          ...file(skill.path),
          name: clip(skill.name),
          description: clip(skill.description)
        })),
        mcpServers: found.mcpServers.map(({ path, ...server }) => ({ ...file(path), ...server })),
        instructions: found.instructions.map(file),
        disabled,
        key,
        problems: found.problems
      }
    } catch (error) {
      return { ...EMPTY, error: safeMessage(error) }
    }
  })

  orca.panels.handle('agentDetail', async (input) => {
    try {
      const result = await read(session)
      // Only a lookup key among the files just listed, never a path to open.
      const agent = result?.found.agents.find((entry) => entry.path === input?.path)
      if (!result || !agent) {
        return { agent: null, error: 'That agent is no longer in the project' }
      }
      const { file } = result
      return {
        agent: {
          ...file(agent.path),
          name: clip(agent.name),
          description: clip(agent.description, 1000),
          model: agent.model,
          tools: agent.tools,
          skills: agent.skills.map(({ name, path }) => ({ name, file: path ? file(path) : null })),
          mcpServers: agent.mcpServers,
          prompt: agent.prompt.slice(0, MAX_PROMPT),
          clipped: agent.prompt.length > MAX_PROMPT
        },
        error: null
      }
    } catch (error) {
      return { agent: null, error: safeMessage(error) }
    }
  })

  orca.panels.handle('definitionOpen', (input) =>
    change(session, input, (project) =>
      openDefinition({ ...project, path: String(input.path) })
    )
  )
  orca.panels.handle('definitionSave', (input) =>
    change(session, input, (project) =>
      saveDefinition({
        ...project,
        path: String(input.path),
        content: String(input.content),
        version: String(input.version)
      })
    )
  )
  orca.panels.handle('definitionCreate', (input) =>
    change(session, input, (project) =>
      createDefinition({ ...project, name: String(input.name), content: String(input.content) })
    )
  )
  orca.panels.handle('definitionToggle', (input) =>
    change(session, input, (project) =>
      setDefinitionEnabled({
        ...project,
        path: String(input.path),
        enabled: input.enabled === true
      })
    )
  )
}
