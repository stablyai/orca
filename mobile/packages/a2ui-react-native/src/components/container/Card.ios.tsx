import React from "react";
import { View } from "react-native";
import { createReactComponent } from "../../adapter";
import { CardApi } from "@a2ui/web_core/v0_9/basic_catalog";

export const Card = createReactComponent(CardApi, ({ props, buildChild }) => {
  return (
    <View
      className="m-a2ui-leaf p-a2ui-container rounded-2xl border border-a2ui-border dark:border-a2ui-dark-border bg-transparent shadow-sm"
      style={{
        maxWidth: "100%",
      }}
    >
      {props.child ? buildChild(props.child) : null}
    </View>
  );
});
