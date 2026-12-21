import { scanLibrary } from './quibo-library.mjs'
import { sampleMode } from './sample-mode.mjs'

const SAMPLE = [
  ['org', 'knowledge', 'knowledge/onboarding.md', 'Team onboarding', 'How new teammates get access, tools and a first task.'],
  ['org', 'rule', 'rules/review.md', 'Review rules', 'Every change gets a second pair of eyes.'],
  ['org', 'skill', 'skills/release/SKILL.md', 'Release', 'Cut a release and publish the notes.'],
  ['org', 'learning', 'learnings/flaky-tests.md', 'Flaky tests', 'Retry once, then open a ticket instead of rerunning.'],
  ['repo:web', 'knowledge', 'knowledge/deploys.md', 'Deploy runbook', 'Steps to ship the web app and roll back safely.'],
  ['repo:web', 'agent', 'agents/reviewer.md', 'Reviewer', 'Reads a diff and flags risky changes.']
].map(([source, kind, path, title, summary]) => ({
  id: `${source}:${path}`,
  source,
  kind,
  path,
  title,
  summary,
  body: `# ${title}\n\n${summary}`
}))

/** One `source=folder` per line, `org` for the org-wide checkout and `repo:<name>` for a repo. */
export function parseLibraryFolders(text) {
  return String(text ?? '')
    .split('\n')
    .flatMap((line) => {
      const at = line.indexOf('=')
      const source = line.slice(0, at).trim()
      const root = line.slice(at + 1).trim()
      return at > 0 && source && root ? [{ source, root }] : []
    })
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerLibrary(orca) {
  orca.commands.register('library', async () => {
    if (await sampleMode(orca)) {
      return { items: SAMPLE, sample: true }
    }
    const folders = parseLibraryFolders(await orca.settings.get('libraryFolders'))
    const items = []
    for (const { source, root } of folders) {
      // One unreadable checkout must not hide the others.
      const entries = await scanLibrary(root, source).catch(() => [])
      items.push(...entries.map(({ version: _version, ...item }) => item))
    }
    return { items, sample: false }
  })
}
