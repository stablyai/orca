import { describe, expect, it } from 'vitest'
import { formatPiNotifyMessage } from './rpc-notify-format'

describe('formatPiNotifyMessage', () => {
  it('collapses Python stack traces in /mcp status output to one-line reasons', () => {
    const raw = [
      'team-insights: connected, 3 tools (codemode)',
      'aha-eng: failed (codemode)',
      '    MCP connection closed',
      '    [12/09/26 18:56:26] INFO     Configuration loaded           config_loader.py:140',
      '    2026-12-09 18:56:26,902 - aha_eng_mcp_server.server - INFO - Starting Aha Eng MCP Server',
      '    Traceback (most recent call last):',
      '      File "/Users/raviyer/.cache/uv/server.py", line 1378, in main',
      '        get_client()',
      '    ValueError: Aha API key is required. Set the AHA_API_KEY environment variable',
      'uff: failed (codemode)',
      '    Failed to resolve MCP server "uff" env "PYTHONPATH" from environment variable: SDMAIN_ROOT',
      'smart-insights: failed (codemode)',
      '    MCP connection closed',
      '    write_stream',
      '        |   File "/Users/raviyer/.cache/uv/server.py", line 140, in wrap',
      '        | smart_insights_mcp_server.errors.exceptions.ConfigError: Missing required config keys in ~/.mcp.conf.yaml',
      '        +------------------------------------'
    ].join('\n')

    expect(formatPiNotifyMessage(raw)).toBe(
      [
        'team-insights: connected, 3 tools (codemode)',
        'aha-eng: failed (codemode) — ValueError: Aha API key is required. Set the AHA_API_KEY environment variable',
        'uff: failed (codemode) — Failed to resolve MCP server "uff" env "PYTHONPATH" from environment variable: SDMAIN_ROOT',
        'smart-insights: failed (codemode) — smart_insights_mcp_server.errors.exceptions.ConfigError: Missing required config keys in ~/.mcp.conf.yaml'
      ].join('\n')
    )
  })

  it('leaves non-MCP notify messages unchanged', () => {
    expect(formatPiNotifyMessage('Command completed without a model call')).toBe(
      'Command completed without a model call'
    )
  })
})
