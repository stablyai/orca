const { existsSync } = require('node:fs')
const { join } = require('node:path')

// MULTIWINDOW BRANCH ONLY (never merge to main):
// ORCA_LAYOUT_OWNER defaults on (`defaultOn: true`) so local dev, vitest, e2e, packaged, and ad hoc
// builds of `multiwindow` run with main-owned layout on without setting ORCA_LAYOUT_OWNER=main.
// Explicit ORCA_LAYOUT_OWNER=window still turns it off for switch-off tests.
// assertNotDarkBuild allows defaultOn switches while continuing to refuse other dark switches.
const DARK_BUILD_SWITCHES = [
  // src/shared/workspace-layout/layout-owner-switch.ts: makes the startup setting able to pick the new layout path
  { variable: 'ORCA_LAYOUT_OWNER', off: 'window', defaultOn: true },
  // src/shared/sidebar-list/feed/sidebar-inputs-switch.ts
  { variable: 'ORCA_SIDEBAR_INPUTS', off: 'window' }
]

function markerFileName(darkSwitch) {
  return `${darkSwitch.variable}_MAIN`
}

function isTurnedOn(darkSwitch, env) {
  return darkSwitch.defaultOn
    ? env[darkSwitch.variable] !== darkSwitch.off
    : env[darkSwitch.variable] === 'main'
}

function turnedOn(env) {
  return DARK_BUILD_SWITCHES.filter((darkSwitch) => isTurnedOn(darkSwitch, env))
}

/** Every switch's define: 'main' only when asked, so other builds fold the branches away. */
function darkBuildDefines(env = process.env) {
  const on = turnedOn(env)
  return Object.fromEntries(
    DARK_BUILD_SWITCHES.map((darkSwitch) => [
      darkSwitch.variable,
      JSON.stringify(on.includes(darkSwitch) ? 'main' : darkSwitch.off)
    ])
  )
}

/** Only the switches asked for: an undeclared switch already reads as off. */
function turnedOnDarkBuildDefines(env = process.env) {
  return Object.fromEntries(
    turnedOn(env).map((darkSwitch) => [darkSwitch.variable, JSON.stringify('main')])
  )
}

function darkBuildMarkerFileNames() {
  return DARK_BUILD_SWITCHES.map(markerFileName)
}

function darkBuildMarkers(env = process.env) {
  return turnedOn(env).map((darkSwitch) => ({
    fileName: markerFileName(darkSwitch),
    text: `Built with ${darkSwitch.variable}=main, for dark testing only.\n`
  }))
}

function assertUnmarked(outputDirs, switches) {
  for (const darkSwitch of switches) {
    const marked = outputDirs.find((dir) => existsSync(join(dir, markerFileName(darkSwitch))))
    if (marked) {
      throw new Error(
        `${marked} holds an ${darkSwitch.variable}=main build; rebuild it without that variable first.`
      )
    }
  }
}

function assertNotDarkBuild(outputDirs, env = process.env) {
  const disallowed = DARK_BUILD_SWITCHES.filter((darkSwitch) => !darkSwitch.defaultOn)
  const asked = disallowed.find((darkSwitch) => isTurnedOn(darkSwitch, env))
  if (asked) {
    throw new Error(
      `${asked.variable}=main is for dark test builds; unset it to package a release.`
    )
  }
  assertUnmarked(outputDirs, disallowed)
}

/** For a build that may itself be dark: refuses only outputs marked by a switch this build has off. */
function assertNoDarkOutputOfOffSwitches(outputDirs, env = process.env) {
  const on = turnedOn(env)
  assertUnmarked(
    outputDirs,
    DARK_BUILD_SWITCHES.filter((darkSwitch) => !on.includes(darkSwitch))
  )
}

module.exports = {
  assertNoDarkOutputOfOffSwitches,
  assertNotDarkBuild,
  darkBuildDefines,
  darkBuildMarkerFileNames,
  darkBuildMarkers,
  turnedOnDarkBuildDefines
}
