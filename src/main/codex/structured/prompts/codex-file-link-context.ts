export const CODEX_FILE_LINK_CONTEXT = {
  orca_file_links: {
    kind: 'application',
    value:
      'For Markdown links to local files on the execution host, use absolute file: URIs. ' +
      'For example, use [Report](file:///tmp/report.png) on macOS/Linux or ' +
      '[Report](file:///D:/workspace/report.png) on Windows. Keep the Windows drive letter, ' +
      'use forward slashes as separators, and percent-encode special filename characters ' +
      'such as spaces, #, and %. Do not use sandbox: for host files.'
  }
} as const
