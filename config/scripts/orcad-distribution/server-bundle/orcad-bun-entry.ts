import process from 'node:process'
import {
  isOrcaInternalChildName,
  ORCA_INTERNAL_CHILD_FLAG
} from '../../../../src/shared/runtime/orcad-internal-child'

async function bootOrcadBunBinary(): Promise<void> {
  if (process.argv[2] === ORCA_INTERNAL_CHILD_FLAG) {
    const childName = process.argv[3] ?? ''
    const remainingArgs = process.argv.slice(4)
    if (!isOrcaInternalChildName(childName)) {
      process.stderr.write(`Unknown internal Orca child target: ${childName}\n`)
      process.exit(1)
    }
    if (childName === 'cli') {
      process.argv = [process.argv[0] ?? 'orca', 'orca', ...remainingArgs]
      await import('../../../../src/cli/index')
      return
    }
    const { dispatchOrcadInternalMainChild } =
      await import('../../../../src/main/orcad/orcad-internal-child-dispatch')
    await dispatchOrcadInternalMainChild(childName, remainingArgs)
    return
  }

  await import('../../../../src/main/orcad/main')
}

void bootOrcadBunBinary().catch((error: unknown) => {
  console.error('[orcad-bun] Fatal startup error:', error)
  process.exit(1)
})
