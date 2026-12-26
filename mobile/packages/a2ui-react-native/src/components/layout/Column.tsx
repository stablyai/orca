import React from "react";
import { View } from "react-native";
import { createReactComponent } from "../../adapter";
import { ColumnApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { ChildList } from "./ChildList";
import { flexStyle } from "./utils";

export const Column = createReactComponent(
  ColumnApi,
  ({ props, buildChild }) => {
    return (
      <View
        style={[
          {
            flexDirection: "column",
            width: "100%",
          },
          flexStyle(props),
        ]}
      >
        <ChildList childList={props.children} buildChild={buildChild} />
      </View>
    );
  },
);
