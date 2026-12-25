import { describe, expect, it } from 'vitest'
import { pluginInstallErrorMessage } from './plugin-error-presentation'
import { pluginGitResolutionErrorMessage } from './plugin-git-install-presentation'

const LOOK_UP_CONNECTION = "Couldn't connect. Check the URL and your connection."
const LOOK_UP_ACCESS =
  "Couldn't read this repository. Check the URL and that your Git account can access it."
const DOWNLOAD_CONNECTION = 'Couldn’t download. Check your connection.'
const DOWNLOAD_GIT = "Couldn't fetch this Git revision. Check the URL, #ref, and access."

const HTTPS = "fatal: unable to access 'https://git.test/acme/notes.git/': "
const SSH_TRAILER =
  '\r\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.'
const NO_HOST = `${HTTPS}Could not resolve host: git.test`

const lookUp = (error: string): string =>
  pluginGitResolutionErrorMessage({ ok: false, reason: 'unreachable', error })
const download = (error: string): string => pluginInstallErrorMessage(new Error(error))

describe('plugin Git connection errors', () => {
  it.each([
    ['unknown host', NO_HOST],
    ['unknown proxy', `${HTTPS}Could not resolve proxy: proxy.test`],
    ['refused', `${HTTPS}Failed to connect to git.test port 443 after 0 ms: Couldn't connect`],
    ['connect timeout', `${HTTPS}Failed to connect to git.test port 443: Operation timed out`],
    ['ssh unknown host', `ssh: Could not resolve hostname git.test: not known${SSH_TRAILER}`],
    ['ssh refused', `ssh: connect to host git.test port 22: Connection refused${SSH_TRAILER}`]
  ])('says the connection failed: %s', (_name, error) => {
    expect(lookUp(error)).toBe(LOOK_UP_CONNECTION)
    expect(download(error)).toBe(DOWNLOAD_CONNECTION)
  })

  it.each([
    ['403', `${HTTPS}The requested URL returned error: 403`],
    ['404', "fatal: repository 'https://git.test/acme/notes.git/' not found"],
    ['500', `${HTTPS}The requested URL returned error: 500`],
    ['sign-in', "fatal: Authentication failed for 'https://git.test/acme/notes.git/'"],
    ['ssh key', `git@git.test: Permission denied (publickey).${SSH_TRAILER}`],
    ['host key', `Host key verification failed.${SSH_TRAILER}`],
    ['certificate', `${HTTPS}SSL certificate problem: self signed certificate`],
    ['proxy denial', `${HTTPS}CONNECT tunnel failed, response 407`],
    ['empty reply', `${HTTPS}Empty reply from server`],
    ['hung up', `fatal: the remote end hung up unexpectedly${SSH_TRAILER}`],
    ['early EOF', 'fatal: early EOF in git fetch'],
    ['process timeout', 'git timed out.'],
    ['wrapped line', `Error invoking remote method 'plugins:install': Error: ${NO_HOST}`]
  ])('keeps the access message: %s', (_name, error) => {
    expect(lookUp(error)).toBe(LOOK_UP_ACCESS)
    expect(download(error)).toBe(DOWNLOAD_GIT)
  })

  it('keeps a missing ref and a failure without details as they were', () => {
    expect(pluginGitResolutionErrorMessage({ ok: false, reason: 'ref-not-found', ref: 'v9' })).toBe(
      'This repository has no tag or branch named v9.'
    )
    expect(lookUp('')).toBe(LOOK_UP_ACCESS)
  })

  it.each([
    ['manifest', 'no orca-plugin.json found in /tmp/notes', 'No readable orca-plugin.json'],
    ['invalid manifest', 'invalid manifest: id', 'orca-plugin.json is invalid'],
    ['version', 'plugin requires Orca 9.0.0', 'This plugin requires a different Orca version'],
    ['unsafe path', 'symlink escapes the plugin', 'The plugin contains an unsafe file path'],
    ['size', 'plugin repository exceeds the download size limit', "The plugin exceeds Orca's"],
    ['moved', 'plugin Git ref moved after it was checked', 'The repository changed after'],
    ['reserved', 'reserved for official Orca plugins', 'This plugin uses a name reserved']
  ])('keeps the refusal over a connection line: %s', (_name, refusal, message) => {
    expect(download(`${refusal}\n${NO_HOST}`)).toContain(message)
  })
})
