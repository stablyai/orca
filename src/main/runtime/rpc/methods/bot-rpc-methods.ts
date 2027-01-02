import { BOT_IMESSAGE_SETUP } from './bots/connectors/bots-imessage'
import { BOT_GROUP_METHODS } from './bots/groups/bot-groups'
import { BOT_METHODS } from './bots'
import { BOT_PROJECT_LINK_METHODS } from './bots/projects/bots-project-links'
import { BOT_TAKE_OVER_METHOD } from './bots/work/take-over'
import { BOT_RUN_SEND_AGAIN_METHOD } from './bots/work/run-send-again'
import { BOT_ACCESS_METHODS } from './bots/access/bots-access'
import { BOT_WISH_METHODS } from './bots/wishes/bots-wishes'
import { BOT_SLACK_METHODS } from './bots/connectors/bots-slack'
import { BOT_LINEAR_METHODS } from './bots/connectors/bots-linear'
import { BOT_GITHUB_METHODS } from './bots/connectors/bots-github'
import { BOT_DISCORD_METHODS } from './bots/connectors/bots-discord'
import { BOT_RESULT_PLACES_METHOD } from './bots/connectors/bots-result-places'
import { BOT_TEAMS_METHODS } from './bots/connectors/bots-teams'
import { BOT_PLUGIN_METHODS } from './bots/connectors/bots-plugin'
import { BOT_TELEGRAM_METHODS } from './bots/connectors/bots-telegram'
import { BOT_LARK_METHODS } from './bots/connectors/bots-lark'
import { BOT_CONNECT_METHODS } from './bots/connectors/bots-connect'
import { BOT_LOOK_AROUND_METHODS } from './bots/work/look-around'
import { BOT_TIDY_UP_METHODS } from './bots/soul-memory/tidy-up'
import { BOT_WORK_METHODS } from './bots/work/bots-work'
import { BOT_ITEMS_METHODS } from './bots/items/bots-items'
import { BOT_CONNECTOR_OFFER_METHOD } from './bots/requests/connector-offer'
import { GOOGLE_SETUP_METHODS } from './bots/google-setup/google-setup'
import { GOOGLE_SETUP_SAVED_KEY_METHODS } from './bots/google-setup/saved-key'
import { BOT_REQUEST_OUTCOME_METHOD } from './bots/requests/request-outcome'
import { WORKTREE_RELEASE_BOT_HOME_METHOD } from './bots/roster/home-release'
import { BOT_CREATE_OFFER_METHOD } from './bots/requests/create-offer'
import { BOT_REMOTE_OFFER_METHODS } from './bots/requests/remote-offers'
import { BOT_OFFER_ANSWER_METHOD } from './bots/requests/offer-answer'
import { BOT_TEMPLATE_METHODS } from './bots/roster/bots-templates'
import { BOT_IMPORT_METHODS } from './bots/roster/bots-import'
import { BOT_SHARE_METHODS } from './bots/sharing/bots-share'
import { BOT_TEAM_SHARES_METHODS } from './bots/sharing/team-shares'
import { BOT_SHARE_PHONE_METHODS } from './bots/sharing/share-phone'
import { BOT_SHARE_RECEIVE_METHODS } from './bots/sharing/share-receive'
import { BOT_LINKS_METHODS } from './bots/connectors/bots-links'
import { BOT_CONNECTORS_METHOD } from './bots/connectors/bots-connectors'
import { BOT_TOOLS_METHODS } from './bots/tools/bots-tools'
import { BOT_TOOLS_HOST_MCP_METHODS } from './bots/tools/host-mcp'
import { BOT_TOOLS_OWNED_SIGN_IN_METHODS } from './bots/tools/owned-sign-in'
import { MCP_SERVER_METHODS } from './mcp-servers/mcp-servers'
import { MCP_SERVER_AGENT_FILE_METHODS } from './mcp-servers/mcp-servers-agent-files'
import { MCP_SERVER_SIGN_IN_METHODS } from './mcp-servers/mcp-servers-sign-in'
import { MCP_SERVER_PASTE_METHODS } from './mcp-servers/mcp-servers-paste'
import { BOT_COMPOSIO_METHODS } from './bots/composio/bots-composio'
import { BOT_COMPOSIO_EVENTS_METHODS } from './bots/composio/composio-events'
import { WEBHOOK_METHODS } from './webhooks'

export const BOT_RPC_METHODS = [
  ...BOT_METHODS,
  ...BOT_PROJECT_LINK_METHODS,
  BOT_TAKE_OVER_METHOD,
  BOT_RUN_SEND_AGAIN_METHOD,
  ...BOT_GROUP_METHODS,
  ...BOT_ACCESS_METHODS,
  ...BOT_WISH_METHODS,
  ...BOT_SLACK_METHODS,
  ...BOT_LINEAR_METHODS,
  ...BOT_GITHUB_METHODS,
  ...BOT_DISCORD_METHODS,
  ...BOT_TEAMS_METHODS,
  BOT_RESULT_PLACES_METHOD,
  BOT_IMESSAGE_SETUP,
  ...BOT_TELEGRAM_METHODS,
  ...BOT_PLUGIN_METHODS,
  ...BOT_LARK_METHODS,
  ...BOT_CONNECT_METHODS,
  ...BOT_LOOK_AROUND_METHODS,
  ...BOT_TIDY_UP_METHODS,
  ...BOT_WORK_METHODS,
  ...BOT_ITEMS_METHODS,
  BOT_CONNECTOR_OFFER_METHOD,
  ...GOOGLE_SETUP_METHODS,
  ...GOOGLE_SETUP_SAVED_KEY_METHODS,
  BOT_REQUEST_OUTCOME_METHOD,
  WORKTREE_RELEASE_BOT_HOME_METHOD,
  BOT_CREATE_OFFER_METHOD,
  ...BOT_REMOTE_OFFER_METHODS,
  BOT_OFFER_ANSWER_METHOD,
  ...BOT_TEMPLATE_METHODS,
  ...BOT_IMPORT_METHODS,
  ...BOT_SHARE_METHODS,
  ...BOT_TEAM_SHARES_METHODS,
  ...BOT_SHARE_PHONE_METHODS,
  ...BOT_SHARE_RECEIVE_METHODS,
  ...BOT_LINKS_METHODS,
  BOT_CONNECTORS_METHOD,
  ...BOT_TOOLS_METHODS,
  ...BOT_TOOLS_HOST_MCP_METHODS,
  ...BOT_TOOLS_OWNED_SIGN_IN_METHODS,
  ...MCP_SERVER_METHODS,
  ...MCP_SERVER_AGENT_FILE_METHODS,
  ...MCP_SERVER_SIGN_IN_METHODS,
  ...MCP_SERVER_PASTE_METHODS,
  ...BOT_COMPOSIO_METHODS,
  ...BOT_COMPOSIO_EVENTS_METHODS,
  ...WEBHOOK_METHODS
] as const
