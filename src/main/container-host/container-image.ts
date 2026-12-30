import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONTAINER_NAME_PREFIX } from '#shared/container-host/container-host-types'
import { runContainerTool } from './container-tool'

// The prompt is short, `project/workspace@Container`, because git needs the long path of the Mac.
const CONTAINERFILE = `FROM docker.io/library/node:24-bookworm
RUN apt-get update \\
 && apt-get install -y --no-install-recommends gh git-lfs jq less ripgrep vim \\
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code @openai/codex
RUN echo "PS1='\\\${PWD##*/${CONTAINER_NAME_PREFIX}????????????/}@Container# '" >> /etc/bash.bashrc
`

const IMAGE = `orca-sandbox:${createHash('sha256').update(CONTAINERFILE).digest('hex').slice(0, 12)}`

/** Builds the image when this Mac does not have it, and returns its tag. */
export async function ensureContainerImage(): Promise<string> {
  const hasImage = await runContainerTool(['image', 'inspect', IMAGE]).then(
    () => true,
    () => false
  )
  if (hasImage) {
    return IMAGE
  }
  const context = await mkdtemp(join(tmpdir(), 'orca-sandbox-image-'))
  try {
    const file = join(context, 'Containerfile')
    await writeFile(file, CONTAINERFILE)
    await runContainerTool(
      ['build', '--progress', 'plain', '--tag', IMAGE, '--file', file, context],
      20 * 60_000
    )
  } finally {
    await rm(context, { recursive: true, force: true })
  }
  return IMAGE
}
