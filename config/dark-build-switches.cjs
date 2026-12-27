const { existsSync } = require('node:fs')
const { join } = require('node:path')

const DARK_BUILD_SWITCHES = [
  // src/shared/sidebar-list/feed/sidebar-inputs-switch.ts
  { variable: 'ORCA_SIDEBAR_INPUTS', off: 'window' },
  // src/shared/plugins/contributions/plugin-chat-app-contribution.ts
  { variable: 'ORCA_CHAT_APP_PLUGINS', off: 'off', desktopOnly: true }
]

function markerFileName(darkSwitch) {
  return `${darkSwitch.variable}_MAIN`
}

function turnedOn(env) {
  return DARK_BUILD_SWITCHES.filter((darkSwitch) => env[darkSwitch.variable] === 'main')
}

/**
 * ORCA_BUILD_UPDATER=off makes a build that never replaces itself with an Orca release, for forks and
 * repackagers that ship their own. Any value but `on` or `off` fails: a typo must not leave the updater in.
 */
function updaterBuildDefine(env) {
  const value = env.ORCA_BUILD_UPDATER ?? 'on'
  if (value !== 'on' && value !== 'off') {
    throw new Error(`ORCA_BUILD_UPDATER must be on or off, got ${JSON.stringify(value)}.`)
  }
  return { ORCA_BUILD_UPDATER: JSON.stringify(value) }
}

/** Every switch's define: 'main' only when asked, so other builds fold the branches away. */
function darkBuildDefines(env = process.env) {
  const on = turnedOn(env)
  return {
    // Not a dark switch, but every bundle that takes those needs it too.
    ...updaterBuildDefine(env),
    ...Object.fromEntries(
      DARK_BUILD_SWITCHES.map((darkSwitch) => [
        darkSwitch.variable,
        JSON.stringify(on.includes(darkSwitch) ? 'main' : darkSwitch.off)
      ])
    )
  }
}

/** For a program that a later build may take over as it is: nothing in it would tell that build. */
function reusableBuildDefines(env = process.env) {
  const desktopOnly = DARK_BUILD_SWITCHES.filter((darkSwitch) => darkSwitch.desktopOnly)
  const off = Object.fromEntries(desktopOnly.map(({ variable }) => [variable, undefined]))
  return darkBuildDefines({ ...env, ...off })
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
  const asked = turnedOn(env)[0]
  if (asked) {
    throw new Error(
      `${asked.variable}=main is for dark test builds; unset it to package a release.`
    )
  }
  assertUnmarked(outputDirs, DARK_BUILD_SWITCHES)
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
  reusableBuildDefines,
  turnedOnDarkBuildDefines
}
