import { expect, it } from 'vitest'
import { remoteUrlWithoutSecrets } from './openshell-sandbox-checkout'

// A token left in a remote URL would be readable by every agent in the sandbox.
it.each([
  ['https://ghp_token@github.com/org/app.git', 'https://github.com/org/app.git'],
  ['https://user:p@ss@git.example:8443/org/app', 'https://git.example:8443/org/app'],
  ['HTTP://user:token@git.example/app', 'HTTP://git.example/app'],
  ['ssh://git:secret@git.example:22/app.git', 'ssh://git@git.example:22/app.git'],
  ['ssh+git://git:secret@git.example/app.git', 'ssh+git://git@git.example/app.git'],
  ['git+ssh://git:secret@git.example/app.git', 'git+ssh://git@git.example/app.git'],
  ['ssh://git@git.example/app.git', 'ssh://git@git.example/app.git'],
  ['git@github.com:org/app.git', 'git@github.com:org/app.git'],
  ['https://github.com/org/app@v2.git', 'https://github.com/org/app@v2.git'],
  ['/srv/git/app.git', '/srv/git/app.git']
])('copies %s into the sandbox as %s', (url, expected) => {
  expect(remoteUrlWithoutSecrets(url)).toBe(expected)
})
