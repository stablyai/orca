package expo.modules.orcahomeshortcuts

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class HomeShortcutLayerRecord : Record {
  @Field val uri: String = ""
  @Field val left: Float = 0f
  @Field val top: Float = 0f
  @Field val width: Float = 1f
  @Field val height: Float = 1f
}

class HomeShortcutTextRecord : Record {
  @Field val value: String = ""
  @Field val color: String = "#ffffff"
}

class HomeShortcutIconRecord : Record {
  @Field val background: String = "#000000"
  @Field val layers: List<HomeShortcutLayerRecord> = emptyList()
  @Field val text: HomeShortcutTextRecord? = null
}

class HomeShortcutRecord : Record {
  @Field val id: String = ""
  @Field val pairedHostId: String = ""
  @Field val executionHost: String = ""
  @Field val look: String = ""
  @Field val label: String = ""
  @Field val url: String = ""
  @Field val icon: HomeShortcutIconRecord = HomeShortcutIconRecord()
}
