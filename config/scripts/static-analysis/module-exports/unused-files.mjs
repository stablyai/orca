const GUARDED = /^(?:src|mobile)\//

// Started by a path this scan cannot see: an HTML page, a build script, Expo, Metro or a plugin.
const ENTRIES = [
  /^mobile\/(?!src\/)/,
  /^mobile\/src\/terminal\/document\/native-document-entry\.ts$/,
  /\/lowlight-unused-all-stub\.js$/,
  /^src\/packages\//,
  /^src\/renderer\/src\/(?:popout|space|pet-window|web\/main)\.tsx$/,
  /^src\/shared\/plugins\/(?:authoring|declarative)\/plugin-(?:declarative-)?host-typings\.ts$/,
  /^src\/shared\/plugins\/declarative\/runtime\/orca-module\.ts$/
]

// By its name a test, a fixture, their support, or code only the compiler reads.
const TEST_ONLY = [
  /^tests\/|\/(?:__\w+__|fixtures|testing|test-[a-z]+|[a-z]+-fixtures|[a-z-]+-eval)\//,
  /(?:^|[/.-])(?:tests?|spec|bench|evals?|stories|performance|fakes?|fixtures?|mocks?|harness|testkit)(?=[.-][\w.-]*$)/,
  /[a-z](?:Harness|Fixture)\.tsx?$/,
  /\.d\.[cm]?ts$|[.-](?:parity|compile-fence|module-types)(?=[.-][\w.-]*$)/
]

// Narrower than TEST_ONLY: the app runs files such as droid-acp-launch-spec.ts.
const TEST_MODULE = /^tests\/|\.(?:test|spec)\.[cm]?[jt]sx?$/

const matches = (patterns, file) => patterns.some((pattern) => pattern.test(file))

/** Files in src/ and mobile/ that no entry reaches, with the files (tests too) that import each. */
export function findUnusedFiles({ modules, variants }) {
  const reached = new Set()
  const pending = []
  const reach = (file) => {
    if (modules.has(file) && !reached.has(file) && !TEST_MODULE.test(file)) {
      reached.add(file)
      pending.push(file)
    }
  }
  for (const file of modules.keys()) {
    if ((!GUARDED.test(file) || matches(ENTRIES, file)) && !matches(TEST_ONLY, file)) {
      reach(file)
    }
  }
  while (pending.length > 0) {
    const file = pending.pop()
    for (const next of [...modules.get(file).targets, ...(variants.get(file) ?? [])]) {
      reach(next)
    }
  }
  // `foo.web.ts` stands and falls with `foo.ts`.
  const variantFiles = new Set([...variants.values()].flat())
  const unused = new Map()
  for (const file of modules.keys()) {
    const checked = GUARDED.test(file) && !variantFiles.has(file) && !matches(TEST_ONLY, file)
    if (checked && !reached.has(file)) {
      unused.set(file, [])
    }
  }
  for (const [file, { targets }] of modules) {
    for (const target of targets) {
      unused.get(target)?.push(file)
    }
  }
  return unused
}
