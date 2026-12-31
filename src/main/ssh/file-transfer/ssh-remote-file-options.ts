import type { RemoteHostPlatform } from '../remote-host/ssh-remote-platform'
import type { SftpNamespacePathMapping } from './sftp/sftp-namespace-resolution'

export type SshRemoteFileOptions = {
  hostPlatform?: RemoteHostPlatform
  // Only uploadDirectory and writeFile honor this, and only on the non-Windows ssh2 branch.
  sftpNamespace?: SftpNamespacePathMapping
}
