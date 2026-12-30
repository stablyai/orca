// @protected-copy: install refusals and trust-event errors.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { isGitConnectionFailure } from '#shared/git/remotes/git-access-failure'

function errorText(cause: unknown): string {
  return errorMessage(cause).toLowerCase()
}

export function pluginInstallErrorMessage(cause: unknown): string {
  const detail = errorText(cause)
  // ENOENT means the folder has no such file, which the next message covers.
  const unreadable = /unreadable orca-plugin\.json: (?!ENOENT)(.+)/.exec(errorMessage(cause))?.[1]
  if (unreadable) {
    return translate(
      'auto.components.settings.pluginError.installManifestUnreadable',
      "Couldn't read orca-plugin.json: {{detail}}",
      { detail: unreadable }
    )
  }
  if (detail.includes('orca-plugin.json') && /(missing|unreadable|no )/.test(detail)) {
    return translate(
      'auto.components.settings.pluginError.installManifestMissing',
      "No readable orca-plugin.json was found. Choose the plugin's root folder."
    )
  }
  if (detail.includes('invalid manifest')) {
    return translate(
      'auto.components.settings.pluginError.installManifestInvalid',
      'orca-plugin.json is invalid. Ask the plugin author to fix the manifest.'
    )
  }
  if (detail.includes('requires orca')) {
    return translate(
      'auto.components.settings.pluginError.incompatible',
      'This plugin requires a different Orca version.'
    )
  }
  if (/(symlink|outside|absolute|path traversal|drive prefix)/.test(detail)) {
    return translate(
      'auto.components.settings.pluginError.installUnsafePath',
      'The plugin contains an unsafe file path or symlink and was not installed.'
    )
  }
  if (/(exceeds|too many)/.test(detail)) {
    return translate(
      'auto.components.settings.pluginError.installLimit',
      "The plugin exceeds Orca's install size or file-count limits."
    )
  }
  if (detail.includes('moved after it was checked')) {
    return translate(
      'auto.components.settings.pluginError.installGitMoved',
      'The repository changed after Orca checked it. Try again.'
    )
  }
  // Why: a fork of an official template keeps its reserved id/publisher, and this refusal used to
  // fall through to a generic failure with no hint to rename (#12598). Checked before the Git
  // heuristic because a reserved key such as `github.x` contains "git".
  if (detail.includes('reserved for official orca plugins')) {
    return translate(
      'auto.components.settings.pluginError.installReservedIdentity',
      'This plugin uses a name reserved for official Orca plugins, which install only from Orca’s catalog. For your own copy or fork, change "id" in orca-plugin.json so it doesn’t start with "orca-", and set "publisher" to your own name.'
    )
  }
  // Why before the Git heuristic: SSH follows a failed connection with a line about access rights.
  if (isGitConnectionFailure(detail)) {
    return translate(
      'auto.components.settings.pluginInstallAction.downloadFailed',
      'Couldn’t download. Check your connection.'
    )
  }
  if (/(git|repository|fetch|clone|checkout|remote)/.test(detail)) {
    return translate(
      'auto.components.settings.pluginError.installGit',
      "Couldn't fetch this Git revision. Check the URL, #ref, and access."
    )
  }
  return translate(
    'auto.components.settings.PluginInstallDialog.installFailed',
    'Plugin installation failed. Check the source and try again.'
  )
}

/** `installed`: a copy Orca installed, so its user can't edit the manifest; dev folders can. */
export function invalidPluginErrorMessage(
  detailValue: string,
  installed = false,
  t: Translate = translate
): string {
  const detail = detailValue.toLowerCase()
  // Why everything but a version gap: the user of an installed copy can't fix its files.
  if (installed && !detail.includes('requires orca')) {
    return t(
      'auto.components.settings.pluginError.installedManifestUnloadable',
      "This version can't load in this Orca. Update or reinstall it."
    )
  }
  if (detail.includes('missing orca-plugin.json')) {
    return t(
      'auto.components.settings.pluginError.invalidManifestMissing',
      'The plugin root is missing orca-plugin.json. Add it, then refresh plugins.'
    )
  }
  if (detail.includes('invalid manifest')) {
    return t(
      'auto.components.settings.pluginError.invalidManifest',
      'orca-plugin.json is invalid. Fix it, then refresh plugins.'
    )
  }
  if (detail.includes('artifact')) {
    return t(
      'auto.components.settings.pluginError.invalidArtifact',
      'A worker or panel file is missing or unsafe. Fix it, then refresh.'
    )
  }
  if (detail.includes('requires orca')) {
    return t(
      'auto.components.settings.pluginError.incompatible',
      'This plugin requires a different Orca version.'
    )
  }
  return t(
    'auto.components.settings.PluginSettingsRow.invalidPluginError',
    "This plugin's files are invalid. Fix them, then refresh."
  )
}

export function pluginConsentErrorMessage(cause: unknown): string {
  const detail = errorText(cause)
  if (/(changed|fingerprint|current|stale|review)/.test(detail)) {
    return translate(
      'auto.components.settings.pluginError.consentChanged',
      'This plugin changed while you were reviewing it. Review it again.'
    )
  }
  return translate(
    'auto.components.settings.PluginConsentDialog.decisionFailed',
    'Could not save the permission decision. Try again.'
  )
}
