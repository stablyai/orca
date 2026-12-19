import { basename } from 'node:path'
import { HubConfigError, readAgentDefinitions, readReviewState } from './quibo-core.mjs'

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
  problems: []
}

const clip = (value, max = MAX_SUMMARY) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

// Hub config errors are the only ones known not to quote file content.
const safeMessage = (error) =>
  error instanceof HubConfigError ? error.message : 'Cannot read the agent definitions'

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
  return { project: basename(root) || root, found, base: review.base, file }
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
      const { project, found, base, file } = result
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
}
