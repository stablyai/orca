import React from "react";
import { View, useColorScheme } from "react-native";
import { Host, OutlinedCard, RNHostView } from "@expo/ui/jetpack-compose";
import { useCSSVariable } from "uniwind";
import { createReactComponent } from "../../adapter";
import { CardApi } from "@a2ui/web_core/v0_9/basic_catalog";

export const Card = createReactComponent(CardApi, ({ props, buildChild }) => {
  const colorScheme = useColorScheme();
  const [lightBorder, darkBorder] = useCSSVariable([
    "--color-a2ui-border",
    "--color-a2ui-dark-border",
  ]);
  const borderColor = String(colorScheme === "dark" ? darkBorder : lightBorder);

  return (
    <View className="m-a2ui-leaf" style={{ maxWidth: "100%" }}>
      <Host matchContents>
        <OutlinedCard border={{ width: 1, color: borderColor }} elevation={0}>
          <RNHostView matchContents>
            <View className="p-a2ui-container">
              {props.child ? buildChild(props.child) : null}
            </View>
          </RNHostView>
        </OutlinedCard>
      </Host>
    </View>
  );
});
