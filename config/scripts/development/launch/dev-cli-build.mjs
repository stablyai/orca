import { buildCli } from '../../cli-build/build-cli.mjs'
import { resolveBuildSourceCommit } from '../../build-identity/build-source-commit.mjs'
import { verifyPackageCliBin } from '../../cli-build/verify-cli-bin.mjs'

// Why: the dev wrappers run out/cli, which electron-vite never rebuilds; a stale CLI can predate the app's protocol.
export async function buildDevCli() {
  try {
    await buildCli()
    verifyPackageCliBin({
      fixExecutable: true,
      fixPackageJson: true,
      sourceCommit: resolveBuildSourceCommit()
    })
    return true
  } catch (error) {
    console.warn(
      `[orca-dev] CLI build failed (orca-dev may run a stale build): ${error?.message ?? error}`
    )
    return false
  }
}
